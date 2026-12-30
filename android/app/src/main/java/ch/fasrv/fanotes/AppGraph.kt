package ch.fasrv.fanotes

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import ch.fasrv.fanotes.sync.OkHttpSyncTransport
import ch.fasrv.fanotes.sync.SyncApi
import ch.fasrv.fanotes.sync.SyncEngine
import ch.fasrv.fanotes.sync.SyncEngineOptions
import ch.fasrv.fanotes.sync.syncPrefixesFromSetting
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
import kotlinx.coroutines.CoroutineScope
import ch.fasrv.fanotes.sync.retrySoon
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File
import java.security.MessageDigest

open class FaNotesApplication : Application() {
    lateinit var graph: AppGraph
        private set

    /** Null until the app is made: a provider can be asked before that. */
    val graphOrNull: AppGraph? get() = if (::graph.isInitialized) graph else null

    /** The windows that are on the screen and show whether a program may look ([AuditBar]). Main thread only. */
    private val auditBars = java.util.WeakHashMap<android.app.Activity, AuditBar>()

    /**
     * The English catalog parses beside startup. The first screen waits for it, so views that read their
     * text once (toolbars, the editor bar) are built in the right language instead of in German.
     */
    val englishCatalog = java.util.concurrent.FutureTask { ch.fasrv.fanotes.desk.loadEnglishCatalogResource() }

    /** The app's own `.fanote` conversion rounds (15 s after start, then hourly). Tests run the conversion themselves. */
    protected open val convertsAtStart: Boolean get() = true

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (::graph.isInitialized) graph.trimMemory(level)
    }

    override fun onCreate() {
        super.onCreate()
        Thread(englishCatalog, "english-catalog").start()
        graph = AppGraph(this)
        graph.handwritingLearning.attach()
        graph.installDiagnosticsHook()
        graph.deviceJournal.started(graph.savedTree() != null, graph.vaultPermissionLost)
        graph.reminders.ensureChannel()
        graph.reminders.onSystemChange()
        graph.scope.launch(Dispatchers.IO) {
            // A process killed during an import leaves its unpacked archive and tool logs behind (A-78).
            val now = System.currentTimeMillis()
            runCatching {
                cacheDir.listFiles()?.filter { ch.fasrv.fanotes.desk.isStaleImportTemp(it.name, now - it.lastModified()) }?.forEach { it.deleteRecursively() }
            }
            runCatching { File(cacheDir, AUDIT_REPORT_FOLDER).deleteRecursively() }
            runCatching { AuditProvider.clearEarlier(cacheDir) }
            graph.deviceJournal.ends()
        }
        graph.scope.launch {
            // `.fanote` working copies: edits a killed process left unpacked go into their archives first (7.5), then
            // open notes are packed when idle (10 s) or at least every 2 minutes (7.3).
            graph.recoverFanotes()
            // The conversion, when due, after the first screen and the first sync are up.
            if (convertsAtStart) launch {
                delay(15_000)
                while (true) {
                    graph.runFanoteRollout()
                    // Notes left open in an editor are tried again in a few minutes, not at the next hourly round.
                    graph.listsBesideArchives.pause(soon = graph.fanoteRolloutStatus.value.retrySoon())
                }
            }
            while (true) {
                delay(5_000)
                graph.packDueFanotes()
            }
        }
        graph.scope.launch {
            // The search index and the public overview wait until the first screen is up.
            delay(8_000)
            graph.docIndex.refresh()
            graph.shares.refreshPublicOverview()
            graph.readBacklog()
        }
        if (Build.VERSION.SDK_INT >= 26) {
            // The always-on sync service is gone (B-6): drop its channel from the system settings.
            getSystemService(NotificationManager::class.java).deleteNotificationChannel(LEGACY_SYNC_CHANNEL)
        }
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            override fun onActivityStarted(activity: android.app.Activity) {
                if (activity is MainActivity || activity is WritingActivity) {
                    auditBars[activity] = AuditBar(activity, graph).also { it.shown() }
                    graph.auditWindows = auditBars.size
                }
                // The app came to the front: re-arm the timer a background job may have paused, and sync now when the
                // last cycle is old, so what other devices changed meanwhile shows up at once.
                if (startedActivities.getAndIncrement() == 0) {
                    graph.engine.resumeAutomaticSync()
                    graph.deviceJournal.shown(true)
                }
                graph.quiet.shown(true)
                graph.scope.launch(Dispatchers.IO) { graph.inkGuard.shown(startedActivities.get() > 0) }
            }

            override fun onActivityStopped(activity: android.app.Activity) {
                auditBars.remove(activity)?.gone()
                graph.auditWindows = auditBars.size
                // One decrement per stop: true once, when the last screen stops.
                val last = startedActivities.decrementAndGet() == 0
                if (!last) return
                graph.deviceJournal.shown(false)
                graph.quiet.shown(false)
                graph.scope.launch(Dispatchers.IO) { graph.inkGuard.shown(startedActivities.get() > 0) }
                // The app left the screen: open `.fanote` notes are packed (the process may be killed from here on).
                graph.scope.launch(kotlinx.coroutines.NonCancellable) { graph.packFanotes() }
                // Left with a large upload not finished: it goes on in a WorkManager job.
                if (graph.engine.hasPendingUploads()) SyncWork.continueSoon(this@FaNotesApplication)
            }

            override fun onActivityCreated(activity: android.app.Activity, savedInstanceState: android.os.Bundle?) = Unit
            override fun onActivityResumed(activity: android.app.Activity) = Unit
            override fun onActivityPaused(activity: android.app.Activity) = Unit
            override fun onActivitySaveInstanceState(activity: android.app.Activity, outState: android.os.Bundle) = Unit
            override fun onActivityDestroyed(activity: android.app.Activity) = Unit
        })
    }

    private val startedActivities = java.util.concurrent.atomic.AtomicInteger(0)

    /** True while any screen of the app is started (visible). */
    val appVisible: Boolean get() = startedActivities.get() > 0

    companion object {
        const val LEGACY_SYNC_CHANNEL = "fanotes-sync"
    }
}

class AppGraph(context: Context) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs = context.getSharedPreferences("fanotes", Context.MODE_PRIVATE)
    private val appContext = context.applicationContext
    private val secrets = VaultSecrets(context)
    /** What happened in the app, on this tablet only (docs/AUDIT.md). */
    val deviceJournal = DeviceJournal(context) { deskCache?.second?.filterKeys { DeviceJournal.secretKey(it) }?.values.orEmpty() }
    /** How many windows on the screen show [AuditBar]: without one the audit access gives no answer. */
    @Volatile internal var auditWindows = 0
    /** Whether a program on a connected computer may read the report. Off until the owner switches it on; never kept. */
    val auditAccess = AuditAccess(File(context.noBackupFilesDir, "audit/access.jsonl"), { vaultId }, { auditWindows > 0 }, later = { scope.launch(Dispatchers.IO) { it.run() } })
    val defaultRoot: File = File(context.filesDir, "vault").apply { mkdirs() }

    /** The vault's real files: what sync reads and writes. */
    var baseVault: VaultIo = DirectoryVault(defaultRoot.toPath())
        private set

    /** Working copies of open `.fanote` notes of the current vault (FANOTE_FORMAT.md 7.2). */
    var fanoteWorkspace: ch.fasrv.fanotes.vault.FanoteWorkspace = fanoteWorkspaceFor(context, baseVault, fingerprint(defaultRoot.absolutePath))
        private set

    /** The vault as the editors see it: the real files, plus the side pages and pictures of open `.fanote` notes. */
    var vault: VaultIo = ch.fasrv.fanotes.vault.FanoteOverlayIo(baseVault) { fanoteWorkspace }
    /** Opt-in diagnostics. Both toggles are off until the user switches them on in Settings → Statistik. */
    val diagnostics: ch.fasrv.fanotes.desk.DiagnosticsClient = ch.fasrv.fanotes.desk.DiagnosticsClient(
        PrefsDiagnosticsStorage(context.getSharedPreferences("fanotes-diagnostics", Context.MODE_PRIVATE)),
        OkHttpDiagnosticsTransport(),
        {
            ch.fasrv.fanotes.desk.DiagnosticsApp(
                version = installedAppVersion(context),
                platform = "android",
                arch = Build.SUPPORTED_ABIS.firstOrNull().orEmpty(),
                language = java.util.Locale.getDefault().language,
            )
        },
    )

    /** The real vault path, the SAF tree URI and its display name, the device model and the device name, so none of them survives scrubbing. */
    private fun diagnosticsContext(): ch.fasrv.fanotes.desk.DiagnosticsContext {
        val tree = prefs.getString("vault-uri", null)?.takeIf { it.isNotBlank() }
        val treeName = tree?.let { treeDisplayName(it) }
        val deviceName = runCatching { android.provider.Settings.Global.getString(appContext.contentResolver, "device_name") }.getOrNull()
        return ch.fasrv.fanotes.desk.DiagnosticsContext(
            vaultPath = defaultRoot.absolutePath,
            homeDir = appContext.filesDir.parent.orEmpty(),
            extraPaths = listOfNotNull(tree),
            extraNames = listOfNotNull(treeName, Build.MODEL, Build.DEVICE, deviceName, prefs.getString("device-name", null))
                .map { it.trim() }.filter { it.length >= 3 },
        )
    }

    private fun treeDisplayName(tree: String): String? = runCatching {
        val uri = android.net.Uri.parse(tree)
        val doc = android.provider.DocumentsContract.buildDocumentUriUsingTree(uri, android.provider.DocumentsContract.getTreeDocumentId(uri))
        appContext.contentResolver.query(doc, arrayOf(android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }.getOrNull()

    fun configureDiagnostics(settings: Map<String, String> = readDesk()) {
        diagnostics.configure(
            ch.fasrv.fanotes.desk.DiagnosticsConsent(usage = settings["diagnostics-usage"] == "on", logs = settings["diagnostics-logs"] == "on"),
            diagnosticsContext(),
        )
    }

    /** Uncaught errors go to the diagnostics ring (class, code, app frames, hash only) and then on to the system handler. */
    fun installDiagnosticsHook() {
        configureDiagnostics()
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching {
                diagnostics.recordError(error)
                diagnostics.flush()
            }
            runCatching { inkGuard.rested() }
            runCatching { deviceJournal.crashed(error) }
            previous?.uncaughtException(thread, error)
        }
    }

    val handwritingLearning by lazy { HandwritingLearning(context.applicationContext, this) }

    /** Search index, note links with the public profile, and system reminders (work package 6). */
    val docIndex by lazy { DocIndexService(appContext, this) }
    val shares by lazy { ShareService(appContext, this) }
    val reminders by lazy { ReminderScheduler(appContext, this) }

    /** This device's readings of handwritten pages, for the search. */
    val inkReadings by lazy { InkReadingStore(java.io.File(appContext.filesDir, "recognition/readings")) }

    /** Handwriting recognition (work package 4): the on-demand ink model and the desktop recognizers. */
    val inkModels by lazy { InkModelStore(appContext, scope).also { it.refresh() } }
    /** Keeps the line model from ending the app at every start. The model of this app version is the only one it takes. */
    val inkGuard by lazy {
        ModelCrashGuard(
            java.io.File(appContext.noBackupFilesDir, "ink-model"), { "${installedAppVersion(appContext)} ${inkModels.manifest.model.sha256}" },
            SystemProcessEnds(appContext), deviceJournal::readerCrashed,
        )
    }
    private val inkRecognizerLazy = lazy { WebInkRecognizer(appContext, inkModels, OnnxInkModel(inkGuard) { inkModels.modelFile() }, inkGuard) }
    val inkRecognizer by inkRecognizerLazy
    val quiet = QuietInput()

    /** Reads the handwriting of all notes for the search, as long as the app runs (see [InkBacklog]). */
    suspend fun readBacklog() {
        if (!inkRecognizer.bundled) return
        // Not after crashes of the model, until the user wants it back.
        inkGuard.awaitAllowed()
        InkBacklog(
            docIndex.sources, inkReadings, DoneFiles(java.io.File(appContext.filesDir, "recognition/readings/done")), quiet,
            inkOf = docIndex::inkOf,
            awaitModel = inkModels::awaitForSearch,
            read = { ink ->
                val language = ch.fasrv.fanotes.recognition.recognitionLanguage(readDesk()[SETTING_RECOGNITION_LANGUAGE])
                inkRecognizer.readPage(ch.fasrv.fanotes.recognition.RecognitionPage(ink.strokes, ink.width, ink.height, language, neural = true), formulas = false)
            },
            publish = docIndex::putHandwriting,
        ).run()
    }

    /**
     * The system asks for memory back (B-22). Once the app is in the background list, or the device is critically low,
     * the recognizer page and its model session go; the next recognition loads them again.
     */
    fun trimMemory(level: Int) {
        val backgrounded = level >= android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND
        val critical = level == android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL
        if ((backgrounded || critical) && inkRecognizerLazy.isInitialized()) runCatching { inkRecognizer.destroy() }
    }

    private fun touchesReminderFiles(paths: Collection<String>) = paths.any {
        it.startsWith("Kalender.") || it.startsWith("Hausaufgaben.")
    }

    /** A note was saved on this device. */
    fun noteSaved(path: String) {
        handwritingLearning.changed(path)
        docIndex.changed()
        shares.noteSaved(path)
        if (touchesReminderFiles(listOf(path)) && reminders.settings.value.enabled) reminders.requestReplan()
    }

    /** Files arrived or went away through sync. */
    internal fun remoteApplied(written: List<String>, removed: List<String>) {
        docIndex.changed()
        shares.synced()
        if (touchesReminderFiles(written + removed) && reminders.settings.value.enabled) reminders.requestReplan()
    }
    /** Insertions of notes whose files are not all written yet (see PendingInserts). */
    var pendingInserts: ch.fasrv.fanotes.vault.PendingInserts = pendingInsertsFor(baseVault, fingerprint(defaultRoot.absolutePath))
        private set
    /** The share links and the sync follow what the store does with the user's files (made on first use: the service needs the graph). */
    private val noteChanges = object : ch.fasrv.fanotes.vault.NoteChanges {
        override fun moving(from: String, to: String?, move: () -> Unit) = shares.noteChanges.moving(from, to, move)
        override fun gone(paths: List<String>) = engine.goneHere(paths)
        override fun going(paths: List<String>) = engine.goingFrom(paths)
        override fun stayed(paths: List<String>) = engine.stayedHere(paths)
    }
    /** What the sync has announced and not written yet: whose handwriting a shared name has is not known then (FANOTE_FORMAT.md 11.3). */
    internal fun awaitedPaths(): Collection<String> = engine.awaitedPaths()
    /** A rename of a folder does not wait for the histories of its notes (see HistoryMoves). */
    private fun afterMove(work: () -> Unit) {
        scope.launch { work() }
    }
    var store: NoteStore = NoteStore(vault, ::noteSaved, fanote = fanoteWorkspace, newArchiveGenerator = ::newArchiveGenerator, pendingInserts = pendingInserts, changes = noteChanges, afterMove = ::afterMove, awaited = ::awaitedPaths)
    var vaultId: String = fingerprint(defaultRoot.absolutePath)
    var initialVaultLabel: String = "Auf diesem Tablet"
    /** A folder was chosen, but its permission is gone (revoked, provider data cleared): the tablet vault stands in. */
    var vaultPermissionLost: Boolean = false
        private set
    /** Paths the sync leaves alone, per owner; owners never clear each other's (see BusyPaths). */
    val busy = ch.fasrv.fanotes.sync.BusyPaths()

    /**
     * Notes shown in an editor right now (per screen), saved or not. The `.fanote` conversion leaves them alone: a
     * note converted under its editor would turn the next stroke's save into a conflict copy.
     */
    val openNotes = ch.fasrv.fanotes.sync.BusyPaths()

    /** Taken before a note is read to be shown or changed, and before it is moved: the conversion never replaces it then. */
    val noteGate = ch.fasrv.fanotes.vault.NoteGate()
    /** Edits the vault refused (a note past what a note file holds), kept in app storage (see NoteRecovery). */
    val noteRecovery = ch.fasrv.fanotes.vault.NoteRecovery(File(context.filesDir, "note-recovery"))
    /** Edits of the task list and calendar that found no quiet moment to be saved (see ListEditStore). */
    val listEdits = ch.fasrv.fanotes.vault.ListEditStore(File(context.filesDir, "list-edits"))
    /** Stories open in the writing mode: sync waits for their files as the gate says (OpenStoryGate). */
    @Volatile var openStories: Set<ch.fasrv.fanotes.sync.OpenStoryGate> = emptySet()
    val remoteListeners = mutableListOf<(List<String>, List<String>) -> Unit>()
    private val stateDir = File(context.filesDir, "sync-state").apply { mkdirs() }
    /** Folders of older versions' first sessions (see [legacySafWorkRoot]) whose working copies are still to be recovered. */
    @Volatile private var legacyLeftover: ch.fasrv.fanotes.vault.LegacyLeftover? = null
    private val glyphFile = File(context.filesDir, "glyph-samples.json")

    /** Says when the next round of the conversion is due. */
    internal val listsBesideArchives = ch.fasrv.fanotes.sync.ListsBesideArchives { baseVault }

    val engine: SyncEngine
    private val syncApi: SyncApi

    init {
        val savedUri = prefs.getString("vault-uri", null)
        if (!savedUri.isNullOrBlank()) {
            val uri = android.net.Uri.parse(savedUri)
            val allowed = context.contentResolver.persistedUriPermissions.any { permission ->
                permission.uri == uri && permission.isReadPermission && permission.isWritePermission
            }
            if (allowed) {
                bindSafVault(SafVault(context, uri), savedUri)
                initialVaultLabel = "Ausgewählter Ordner"
            } else {
                // The stored folder stays remembered; the user is told to choose it again (B-17).
                vaultPermissionLost = true
            }
        }
        // Every build that reads and writes `.fanote` says so, whatever its flag (FANOTE-SERVER-API.md 1).
        syncApi = SyncApi(OkHttpSyncTransport(defaultHeaders = ::languageHeader), clientHeader = {
            ch.fasrv.fanotes.sync.syncClientHeader("tablet", installedAppVersion(appContext), "android", listOf(ch.fasrv.fanotes.sync.FANOTE_CAPABILITY))
        })
        engine = SyncEngine(
            syncApi,
            SyncEngineOptions(
                platform = "android",
                deviceName = { prefs.getString("device-name", null)?.ifBlank { null } ?: android.os.Build.MODEL.ifBlank { "Android tablet" } },
                automatic = { prefs.getBoolean("sync-automatic", true) },
                isPathBusy = { path -> path in busy || openStories.any { it.isBusy(path) } },
                excludedPrefixes = { syncPrefixesFromSetting(readDesk()["sync-excluded"]) },
                includeHistory = { readDesk()["sync-history"] == "on" },
                onApplied = { written, removed ->
                    listsBesideArchives.applied(written)
                    synchronized(remoteListeners) { remoteListeners.toList() }.forEach { it(written, removed) }
                    handwritingLearning.changed(written + removed)
                    remoteApplied(written, removed)
                },
                // Large files (PDFs, big archives) follow after the notes, streamed here and resumable, never in memory.
                downloadDirectory = { File(appContext.cacheDir, "sync-downloads") },
                onEvent = deviceJournal::sync,
            ),
        )
        engine.attach(host())
        scope.launch { engine.state.collect { updateAccountStatsGate(it) } }
    }

    /** This install's id for its account statistics file (`.fanotes/stats/<id>.json`, AccountStats.kt). */
    val statsDevice: String by lazy { ch.fasrv.fanotes.desk.loadOrCreateAccountStatsDevice(File(appContext.noBackupFilesDir, "account-stats-device")) }
    private var accountStatsRecorder: ch.fasrv.fanotes.desk.AccountStatsRecorder? = null
    private var accountStatsLastSyncAtStart: String? = null

    /**
     * The account statistics of the open vault. One recorder per vault: a recorder keeps its vault, so what the
     * last one collected is written into the vault it belongs to after a switch.
     */
    @Synchronized
    fun accountStats(): ch.fasrv.fanotes.desk.AccountStatsRecorder {
        val io = vault
        accountStatsRecorder?.takeIf { it.io === io }?.let { return it }
        accountStatsRecorder?.let { previous -> scope.launch(Dispatchers.IO) { previous.flush() } }
        val recorder = ch.fasrv.fanotes.desk.AccountStatsRecorder(io, statsDevice, "tablet", onWritten = { engine.notifyLocalChange() })
        accountStatsRecorder = recorder
        accountStatsLastSyncAtStart = engine.state.value.lastSyncAt
        updateAccountStatsGate(engine.state.value)
        return recorder
    }

    /** Signed in, a device creates its stats file only after the first finished cycle; then the old page stats are imported once. */
    private fun updateAccountStatsGate(state: ch.fasrv.fanotes.sync.SyncPublicState) {
        val recorder = synchronized(this) { accountStatsRecorder } ?: return
        if (recorder.canCreate || !ch.fasrv.fanotes.desk.AccountStatsRecorder.mayCreate(state, accountStatsLastSyncAtStart)) return
        recorder.canCreate = true
        scope.launch(Dispatchers.IO) {
            runCatching { recorder.migrate({ ch.fasrv.fanotes.desk.famdPageStatsEntries(recorder.io) }, wordsFromDocument = true) }
            recorder.flush()
        }
    }

    /**
     * The `.fanote` feature flag (Einstellungen → Konto & Sync), on by default since beta.5; only an explicit "off" disables it. Off: `.fanote` notes open read-only and nothing is
     * converted or written as an archive. Reading is always on.
     */
    fun fanoteEnabled(): Boolean = readDesk()["fanote-format"] != "off"

    /**
     * `.fanote` notes can be edited: the flag is on, or the sync account already uses `.fanote` (another device
     * converted it; read-only notes would leave this device unable to write at all). While a conversion is reverted,
     * archives stay read-only.
     */
    fun fanoteWritable(): Boolean = fanoteEnabled() || accountUsesFanote()

    /** Whether the sync account uses `.fanote` (another device converted it). A test replaces it. */
    internal var accountUsesFanote: () -> Boolean = { runCatching { engine.state.value.info?.fanote?.usesFanote == true }.getOrDefault(false) }

    /**
     * Whether a note taken in now may stay a `.fanote` archive (flag on as well): the account is converted, or the vault
     * is local and never synced ([ch.fasrv.fanotes.sync.archivesForNewNotes]). A test replaces it.
     */
    internal var newNotesAsArchives: suspend () -> Boolean = { ch.fasrv.fanotes.sync.archivesForNewNotes(engine) }

    /** When the `.fanote` flag was last switched on (ms; 0 when unknown): an undo after that is not converted again. */
    fun fanoteOnSince(): Long = readDesk()["fanote-format-since"]?.toLongOrNull() ?: 0L

    /** What the conversion of this vault did last (Einstellungen → Konto & Sync). */
    val fanoteRolloutStatus = kotlinx.coroutines.flow.MutableStateFlow<ch.fasrv.fanotes.sync.FanoteRolloutStatus?>(null)
    private val fanoteRolloutLock = kotlinx.coroutines.sync.Mutex()
    /** How long the conversion waits before trying notes open in an editor again (tests shorten it). */
    @Volatile internal var fanoteBusyWaitMs = 10_000L
    /** A note saved more recently than this waits too (0 in tests, which convert what they just wrote). */
    @Volatile internal var fanoteQuietMs = ch.fasrv.fanotes.vault.MIGRATION_QUIET_MS

    /**
     * Converts the vault when it is due (FANOTE-SERVER-API.md 4): a local vault at once, a synced one only as the
     * server's leader once every device is ready, and notes written offline once the account is converted. Only with
     * the flag on. Open working copies are packed first; a run that stops resumes from its journal next time.
     */
    suspend fun runFanoteRollout() {
        if (!fanoteEnabled()) {
            fanoteRolloutStatus.value = ch.fasrv.fanotes.sync.FanoteRolloutStatus.FlagOff
            return
        }
        if (!fanoteRolloutLock.tryLock()) return
        try {
            packFanotes()
            val io = baseVault
            val boundVaultId = vaultId
            val signedIn = engine.currentSession() != null
            val rollout = ch.fasrv.fanotes.sync.FanoteRollout(
                api = if (signedIn) syncApi else null,
                session = { engine.currentSession() },
                migration = { lease ->
                    ch.fasrv.fanotes.vault.FanoteMigration(
                        io,
                        File(appContext.noBackupFilesDir, "fanote-migration").apply { mkdirs() },
                        fanoteGenerator(),
                        deviceName = { deviceName().ifBlank { Build.MODEL.ifBlank { "Android tablet" } } },
                        lease = lease,
                        // The sync learns every file the conversion removes or writes back (FANOTE-REVIEW-1 blocker 1).
                        // This device's live links learn it too, before the old file goes.
                        hooks = shares.rememberingConversion(boundVaultId, io, ch.fasrv.fanotes.sync.syncHooksFor(engine)),
                        inUse = { path -> path in openNotes || path in busy },
                        busyWaitMs = fanoteBusyWaitMs,
                        quietMs = fanoteQuietMs,
                        gate = noteGate,
                        exclusive = { path, action -> fanoteWorkspace.alone(path, action) },
                        rename = { path, name -> store.rename(path, name) },
                        awaited = ::awaitedPaths,
                    )
                },
                syncCycle = {
                    engine.recheckFanoteState()
                    engine.syncNow("fanote")
                },
                flag = { fanoteEnabled() },
                // A vault that ever synced waits for its account; it never converts as a local one (blocker 8).
                hadAccount = { engine.vaultHadAccount() },
                // An undo on another device is respected: no reconversion until the flag is switched on again.
                flagOnSince = { fanoteOnSince() },
            )
            val status = try {
                rollout.step()
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                ch.fasrv.fanotes.sync.FanoteRolloutStatus.Stopped(error.javaClass.simpleName)
            }
            fanoteRolloutStatus.value = status
            deviceJournal.converted(status)
            if (status is ch.fasrv.fanotes.sync.FanoteRolloutStatus.Ran && status.report.converted > 0) {
                docIndex.changed()
                if (reminders.settings.value.enabled) reminders.requestReplan()
            }
        } finally {
            fanoteRolloutLock.unlock()
        }
    }

    /**
     * Makes [io] the vault: its edits of open `.fanote` notes are packed first, then sync, the store and the working
     * copies follow the new vault, and sessions a killed process left behind are recovered.
     */
    @Synchronized
    private fun bindVault(io: VaultIo, id: String) {
        // A leftover belongs to the vault it was found for; whatever vault comes now, it does not.
        legacyLeftover = null
        val previous = fanoteWorkspace
        if (previous.io !== io) runCatching { previous.packAll() }
        baseVault = io
        vaultId = id
        // Asked now, so that an access to the other vault ends with it.
        auditAccess.state()
        fanoteWorkspace = fanoteWorkspaceFor(appContext, io, id)
        pendingInserts = pendingInsertsFor(io, id)
        vault = ch.fasrv.fanotes.vault.FanoteOverlayIo(io) { fanoteWorkspace }
        store = NoteStore(vault, ::noteSaved, fanote = fanoteWorkspace, newArchiveGenerator = ::newArchiveGenerator, pendingInserts = pendingInserts, changes = noteChanges, afterMove = ::afterMove, awaited = ::awaitedPaths)
    }

    private fun bindSafVault(io: VaultIo, treeUri: String) {
        bindVault(io, ch.fasrv.fanotes.vault.safVaultId(treeUri))
        legacySafWorkRoot(treeUri, io)
        runCatching {
            ch.fasrv.fanotes.vault.adoptLegacySyncState(
                ch.fasrv.fanotes.vault.legacySafSyncStateFile(stateDir, treeUri),
                ch.fasrv.fanotes.vault.syncStateFile(stateDir, vaultId),
                vaultLists = { io.list("").isNotEmpty() },
                exists = { path -> io.exists(path) },
            )
        }
    }

    /**
     * Puts an insertion right that a killed app left half written, before anything opens, packs or syncs a note.
     */
    private fun pendingInsertsFor(io: VaultIo, id: String) =
        ch.fasrv.fanotes.vault.PendingInserts(File(appContext.noBackupFilesDir, "pending-inserts/$id")).also { pending ->
            pending.repair(io)
        }

    /**
     * The generator for a note created now as an archive, or null (flag off, account not converted, share): the store
     * then creates a legacy file. Runs on the caller's thread: it only reads the engine state and one small file.
     */
    private fun newArchiveGenerator(): ch.fasrv.fanotes.fanote.FanoteGenerator? =
        if (fanoteEnabled() && runCatching { kotlinx.coroutines.runBlocking { newNotesAsArchives() } }.getOrDefault(false)) fanoteGenerator() else null

    /** Names this app in the manifests of the archives it writes. */
    fun fanoteGenerator() = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", installedAppVersion(appContext), "android")

    /** Packs every working copy with edits (leaving the app, a vault switch). Safe to call from any thread. */
    fun packFanotes() {
        runCatching { fanoteWorkspace.packAll() }
    }

    /**
     * The background job's work (SyncWorker): `.fanote` working copies are packed first (also those a killed process
     * left), so edits still unpacked when the app went away reach their archives even without a visible app; then one
     * sync cycle when signed in. False when signed out.
     */
    suspend fun backgroundSync(): Boolean {
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            recoverFanotes()
            packFanotes()
        }
        if (!engine.startIfNeeded()) return false
        engine.syncNow("background")
        // Large files download after the cycle; the job gives them time (what is not done is continued next time).
        engine.awaitBackgroundDownloads(ch.fasrv.fanotes.sync.BACKGROUND_DOWNLOAD_WAIT_MS)
        return true
    }

    /** Packs the working copies that are due (idle or long open); a failed pack keeps its edits for the next try. */
    fun packDueFanotes() {
        val workspace = fanoteWorkspace
        for (path in runCatching { workspace.duePacks() }.getOrDefault(emptyList())) {
            runCatching { workspace.pack(path) }.onFailure { android.util.Log.w("FaNotes", "fanote pack failed: ${it.javaClass.simpleName}") }
        }
        runCatching { workspace.settleTimes() }
    }

    /** Sessions a killed process left behind are packed (or kept, when they cannot be read). */
    fun recoverFanotes() {
        runCatching { fanoteWorkspace.recover() }
        recoverLegacyWorkingCopies()
    }

    /**
     * Working copies the first session of a chosen folder kept under its old name (see [legacySafWorkRoot]) are recovered
     * like any leftover: packed into their archive unless that changed meanwhile (then a conflict copy), never over a
     * newer archive. What cannot be recovered stays where it is.
     */
    private fun recoverLegacyWorkingCopies() {
        // Read the pair once; it is refused when the present vault is not the one it belongs to (a switch is under way or done).
        val leftover = legacyLeftover ?: return
        val workspace = fanoteWorkspace
        val id = vaultId
        val io = baseVault
        if (!leftover.root.isDirectory) { legacyLeftover = null; return }
        if (workspace.io !== io) return
        val results = runCatching { leftover.recover(id, io, workspace.options) }.getOrNull() ?: return
        if (results.isNotEmpty()) results.keys.forEach { runCatching { noteSaved(it) } }
        leftover.root.delete() // only when empty
        if (!leftover.root.exists()) legacyLeftover = null
    }

    private fun legacySafWorkRoot(treeUri: String, io: VaultIo) {
        val root = ch.fasrv.fanotes.vault.legacySafWorkRoot(appContext.noBackupFilesDir, treeUri)
        legacyLeftover = if (root.isDirectory) ch.fasrv.fanotes.vault.LegacyLeftover(vaultId, io, root) else null
    }

    private fun fanoteWorkspaceFor(context: Context, io: VaultIo, id: String) = ch.fasrv.fanotes.vault.FanoteWorkspace(
        io,
        ch.fasrv.fanotes.vault.fanoteWorkRoot(context.noBackupFilesDir, id),
        ch.fasrv.fanotes.vault.FanoteWorkspaceOptions(
            generator = fanoteGenerator(),
            deviceName = { prefs.getString("device-name", null)?.ifBlank { null } ?: Build.MODEL.ifBlank { "Android tablet" } },
            writable = { fanoteWritable() },
            maxArchiveBytes = { ch.fasrv.fanotes.sync.syncMaxFileBytes },
            onPacked = { path ->
                noteSaved(path)
                // Packs run only after start-up; the guard covers a recovery that would finish first.
                runCatching { engine.notifyLocalChange() }
            },
            recovery = { noteRecovery },
            onProblem = { what, error -> android.util.Log.w("FaNotes", "fanote session ${what.hashCode()}: ${error.javaClass.simpleName}") },
        ),
    )

    /** The open vault with its id, as one: a switch cannot come between them. */
    class BoundVault(val id: String, val io: VaultIo, val store: NoteStore, private val workspace: ch.fasrv.fanotes.vault.FanoteWorkspace) {
        /** After a write into a folder that is no longer open: nothing else packs its archives any more. */
        fun pack() { workspace.packAll() }
    }

    @Synchronized
    fun boundVault() = BoundVault(vaultId, vault, store, fanoteWorkspace)

    fun useDirectory(root: File) {
        // The links of the vault being left are tied to it first (see ShareService).
        shares
        bindVault(DirectoryVault(root.toPath()), ch.fasrv.fanotes.vault.directoryVaultId(root.absolutePath))
        engine.attach(host())
        handwritingLearning.attach()
        docIndex.changed()
        replanRemindersForNewVault()
    }

    /** The alarms of the vault just left must not fire, and the new vault's events get planned now (B-14). */
    private fun replanRemindersForNewVault() {
        if (reminders.settings.value.enabled) reminders.requestReplan(0)
    }

    /** A folder chosen through the picker: its id is the one the next start gives it ([safVaultId]). */
    fun useSaf(io: VaultIo, treeUri: String) {
        shares
        bindSafVault(io, treeUri)
        engine.attach(host())
        handwritingLearning.attach()
        docIndex.changed()
        replanRemindersForNewVault()
    }

    /**
     * Where the Statistik page keeps what it read from each note of the open vault, so opening it again
     * (or after the app restarted) does not read the vault again. One file per vault, in private storage.
     */
    fun statsCache(): ch.fasrv.fanotes.desk.StatsCacheStore =
        ch.fasrv.fanotes.desk.FileStatsCacheStore(File(File(appContext.filesDir, "stats-cache"), fingerprint(vaultId) + ".jsonl"))

    fun rememberTree(uri: String?) {
        prefs.edit().putString("vault-uri", uri).apply()
    }

    fun savedTree(): String? = prefs.getString("vault-uri", null)

    /** Gives back the lasting permission of a folder that is no longer the vault, so grants do not pile up. */
    fun releaseTree(uri: String) {
        runCatching {
            appContext.contentResolver.releasePersistableUriPermission(
                android.net.Uri.parse(uri),
                android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        }
    }

    fun setDeviceName(name: String) {
        prefs.edit().putString("device-name", name.take(80)).apply()
    }

    fun deviceName(): String = prefs.getString("device-name", null).orEmpty()

    fun setAutomatic(enabled: Boolean) {
        prefs.edit().putBoolean("sync-automatic", enabled).apply()
    }

    fun automatic(): Boolean = prefs.getBoolean("sync-automatic", true)

    private val deskSealer = KeystoreDeskSealer()
    @Volatile private var deskCache: Pair<String, Map<String, String>>? = null

    /** The app's language for the server, which words its errors in it (else they come in English). */
    fun languageHeader(): Map<String, String> =
        ch.fasrv.fanotes.desk.acceptLanguageHeader(readDesk()["ui-language"], listOf(java.util.Locale.getDefault().toLanguageTag()))

    /** The desk settings; the AI keys and the homework secret are opened from their keystore-sealed form (B-26). */
    fun readDesk(): Map<String, String> {
        val raw = prefs.getString("desk-settings", null).orEmpty()
        deskCache?.takeIf { it.first == raw }?.let { return it.second }
        val stored = raw
            .lineSequence()
            .mapNotNull { line ->
                val cut = line.indexOf('=')
                if (cut <= 0) null else line.substring(0, cut) to line.substring(cut + 1)
            }
            .toMap()
        val opened = ch.fasrv.fanotes.desk.openDeskSecrets(stored, deskSealer)
        // Secrets saved by an older version are plain: write them back sealed (sealing keeps the plain value if it fails).
        if (opened.needsRewrite) {
            writeDesk(opened.values)
        } else {
            deskCache = raw to opened.values
        }
        return opened.values
    }

    fun readCustomCss(): String = prefs.getString("custom-css", null).orEmpty()

    fun writeCustomCss(value: String) {
        prefs.edit().putString("custom-css", value.take(ch.fasrv.fanotes.desk.CUSTOM_CSS_MAX)).apply()
    }

    fun writeDesk(values: Map<String, String>) {
        val sealed = ch.fasrv.fanotes.desk.sealDeskSecrets(values, deskSealer)
        val text = sealed.entries.joinToString("\n") { (key, value) -> "$key=${value.replace("\n", " ")}" }
        prefs.edit().putString("desk-settings", text).apply()
        deskCache = text to values
    }

    fun readWorkspace(vaultId: String): String? = prefs.getString("workspace-$vaultId", null)

    fun writeWorkspace(vaultId: String, json: String) {
        prefs.edit().putString("workspace-$vaultId", json).apply()
    }

    /** The running task timer of this vault (see `StudyTimerRecord`), kept so it survives a killed process. */
    fun readStudyTimer(vaultId: String): String? = prefs.getString("study-timer-$vaultId", null)

    /** Stores the running task timer; null removes it. */
    fun writeStudyTimer(vaultId: String, json: String?) {
        val edit = prefs.edit()
        if (json == null) edit.remove("study-timer-$vaultId") else edit.putString("study-timer-$vaultId", json)
        edit.apply()
    }

    fun readExpandedFolders(vaultId: String): String? = prefs.getString("fanotes.treeExpanded.v1-$vaultId", null)

    fun writeExpandedFolders(vaultId: String, json: String) {
        prefs.edit().putString("fanotes.treeExpanded.v1-$vaultId", json).apply()
    }

    fun readPaperViews(): String? = prefs.getString(ch.fasrv.fanotes.desk.PAPER_VIEW_MEMORY_KEY, null)

    fun writePaperViews(json: String) {
        prefs.edit().putString(ch.fasrv.fanotes.desk.PAPER_VIEW_MEMORY_KEY, json).apply()
    }

    /** The saved letter samples; a damaged file is set aside first so the next save cannot overwrite it. */
    fun loadGlyphLibrary(): ch.fasrv.fanotes.ink.GlyphLibraryLoad = ch.fasrv.fanotes.ink.loadGlyphLibraryFile(glyphFile)

    fun readGlyphLibrary(): String = if (glyphFile.isFile) glyphFile.readText() else ""

    fun writeGlyphLibrary(text: String) {
        if (text.isEmpty()) {
            glyphFile.delete()
        } else {
            ch.fasrv.fanotes.vault.writeFileAtomically(glyphFile, text.toByteArray())
        }
    }

    /** Bound to the vault of this moment: a cycle that runs while the vault changes finishes on its own vault (B-18). */
    /** The sync's view of the vault (internal for the tests). */
    internal fun host(): IoSyncHost {
        val boundVault = baseVault
        val boundId = vaultId
        val boundWorkspace = fanoteWorkspace
        return IoSyncHost(
            io = { boundVault },
            currentVaultId = { boundId },
            stateFile = { ch.fasrv.fanotes.vault.syncStateFile(stateDir, it) },
            secrets = secrets,
            workspace = { boundWorkspace },
        )
    }
}

private fun fingerprint(value: String): String = ch.fasrv.fanotes.vault.vaultFingerprint(value)
