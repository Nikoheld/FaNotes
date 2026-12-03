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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File
import java.security.MessageDigest

open class FaNotesApplication : Application() {
    lateinit var graph: AppGraph
        private set

    /**
     * The English catalog parses beside startup. The first screen waits for it, so views that read their
     * text once (toolbars, the editor bar) are built in the right language instead of in German.
     */
    val englishCatalog = java.util.concurrent.FutureTask { ch.fasrv.fanotes.desk.loadEnglishCatalogResource() }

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
        graph.reminders.ensureChannel()
        graph.reminders.onSystemChange()
        graph.scope.launch(Dispatchers.IO) {
            // A process killed during an import leaves its unpacked archive and tool logs behind (A-78).
            val now = System.currentTimeMillis()
            runCatching {
                cacheDir.listFiles()?.filter { ch.fasrv.fanotes.desk.isStaleImportTemp(it.name, now - it.lastModified()) }?.forEach { it.deleteRecursively() }
            }
        }
        graph.scope.launch {
            // The search index and the public overview wait until the first screen is up.
            delay(8_000)
            graph.docIndex.refresh()
            graph.shares.refreshPublicOverview()
        }
        if (Build.VERSION.SDK_INT >= 26) {
            // The always-on sync service is gone (B-6): drop its channel from the system settings.
            getSystemService(NotificationManager::class.java).deleteNotificationChannel(LEGACY_SYNC_CHANNEL)
        }
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            override fun onActivityStarted(activity: android.app.Activity) {
                // The app came to the front: re-arm the timer a background job may have paused, and sync now when the
                // last cycle is old, so what other devices changed meanwhile shows up at once.
                if (startedActivities.getAndIncrement() == 0) graph.engine.resumeAutomaticSync()
            }

            override fun onActivityStopped(activity: android.app.Activity) {
                // Left with a large upload not finished: it goes on in a WorkManager job.
                if (startedActivities.decrementAndGet() == 0 && graph.engine.hasPendingUploads()) SyncWork.continueSoon(this@FaNotesApplication)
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
    private val secrets = VaultSecrets(context)
    val defaultRoot: File = File(context.filesDir, "vault").apply { mkdirs() }
    var vault: VaultIo = DirectoryVault(defaultRoot.toPath())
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
    private val appContext = context.applicationContext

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
            previous?.uncaughtException(thread, error)
        }
    }

    val handwritingLearning by lazy { HandwritingLearning(context.applicationContext, this) }

    /** Search index, note links with the public profile, and system reminders (work package 6). */
    val docIndex by lazy { DocIndexService(appContext, this) }
    val shares by lazy { ShareService(appContext, this) }
    val reminders by lazy { ReminderScheduler(appContext, this) }

    /** Handwriting recognition (work package 4): the on-demand ink model and the desktop recognizers. */
    val inkModels by lazy { InkModelStore(appContext, scope).also { it.refresh() } }
    private val inkRecognizerLazy = lazy { WebInkRecognizer(appContext, inkModels, OnnxInkModel { inkModels.modelFile() }) }
    val inkRecognizer by inkRecognizerLazy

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
    private fun remoteApplied(written: List<String>, removed: List<String>) {
        docIndex.changed()
        if (touchesReminderFiles(written + removed) && reminders.settings.value.enabled) reminders.requestReplan()
    }
    var store: NoteStore = NoteStore(vault, ::noteSaved)
    var vaultId: String = fingerprint(defaultRoot.absolutePath)
    var initialVaultLabel: String = "Auf diesem Tablet"
    /** A folder was chosen, but its permission is gone (revoked, provider data cleared): the tablet vault stands in. */
    var vaultPermissionLost: Boolean = false
        private set
    /** Paths the sync leaves alone, per owner; owners never clear each other's (see BusyPaths). */
    val busy = ch.fasrv.fanotes.sync.BusyPaths()
    /** Edits the vault refused (a note past what a note file holds), kept in app storage (see NoteRecovery). */
    val noteRecovery = ch.fasrv.fanotes.vault.NoteRecovery(File(context.filesDir, "note-recovery"))
    /** Stories open in the writing mode: sync waits for their files as the gate says (OpenStoryGate). */
    @Volatile var openStories: Set<ch.fasrv.fanotes.sync.OpenStoryGate> = emptySet()
    val remoteListeners = mutableListOf<(List<String>, List<String>) -> Unit>()
    private val stateDir = File(context.filesDir, "sync-state").apply { mkdirs() }
    private val glyphFile = File(context.filesDir, "glyph-samples.json")

    val engine: SyncEngine

    init {
        val savedUri = prefs.getString("vault-uri", null)
        if (!savedUri.isNullOrBlank()) {
            val uri = android.net.Uri.parse(savedUri)
            val allowed = context.contentResolver.persistedUriPermissions.any { permission ->
                permission.uri == uri && permission.isReadPermission && permission.isWritePermission
            }
            if (allowed) {
                vault = SafVault(context, uri)
                store = NoteStore(vault, ::noteSaved)
                vaultId = fingerprint(savedUri)
                initialVaultLabel = "Ausgewählter Ordner"
            } else {
                // The stored folder stays remembered; the user is told to choose it again (B-17).
                vaultPermissionLost = true
            }
        }
        engine = SyncEngine(
            SyncApi(OkHttpSyncTransport()),
            SyncEngineOptions(
                platform = "android",
                deviceName = { prefs.getString("device-name", null)?.ifBlank { null } ?: android.os.Build.MODEL.ifBlank { "Android tablet" } },
                automatic = { prefs.getBoolean("sync-automatic", true) },
                isPathBusy = { path -> path in busy || openStories.any { it.isBusy(path) } },
                excludedPrefixes = { syncPrefixesFromSetting(readDesk()["sync-excluded"]) },
                includeHistory = { readDesk()["sync-history"] == "on" },
                onApplied = { written, removed ->
                    synchronized(remoteListeners) { remoteListeners.toList() }.forEach { it(written, removed) }
                    handwritingLearning.changed(written + removed)
                    remoteApplied(written, removed)
                },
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

    fun useDirectory(root: File) {
        vault = DirectoryVault(root.toPath())
        store = NoteStore(vault, ::noteSaved)
        vaultId = fingerprint(root.absolutePath)
        engine.attach(host())
        handwritingLearning.attach()
        docIndex.changed()
        replanRemindersForNewVault()
    }

    /** The alarms of the vault just left must not fire, and the new vault's events get planned now (B-14). */
    private fun replanRemindersForNewVault() {
        if (reminders.settings.value.enabled) reminders.requestReplan(0)
    }

    fun useSaf(io: VaultIo, id: String) {
        vault = io
        store = NoteStore(vault, ::noteSaved)
        vaultId = id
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
    private var deskCache: Pair<String, Map<String, String>>? = null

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

    fun readGlyphLibrary(): String = if (glyphFile.isFile) glyphFile.readText() else ""

    fun writeGlyphLibrary(text: String) {
        if (text.isEmpty()) {
            glyphFile.delete()
        } else {
            glyphFile.writeText(text)
        }
    }

    /** Bound to the vault of this moment: a cycle that runs while the vault changes finishes on its own vault (B-18). */
    private fun host(): IoSyncHost {
        val boundVault = vault
        val boundId = vaultId
        return IoSyncHost(
            io = { boundVault },
            currentVaultId = { boundId },
            stateFile = { File(stateDir, fingerprint(it) + ".json") },
            secrets = secrets,
        )
    }
}

private fun fingerprint(value: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
    return digest.joinToString("") { "%02x".format(it) }.take(32)
}
