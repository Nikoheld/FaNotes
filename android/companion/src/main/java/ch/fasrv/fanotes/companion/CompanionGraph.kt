package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.PlannedAbsence
import ch.fasrv.fanotes.schulnetz.SCHOOL_VAULT_DIR
import ch.fasrv.fanotes.schulnetz.isLesson
import ch.fasrv.fanotes.schulnetz.parseTamSetup
import ch.fasrv.fanotes.schulnetz.tamLoginPage
import ch.fasrv.fanotes.schulnetz.tamReadLight
import ch.fasrv.fanotes.schulnetz.tamSilentLoginLink
import ch.fasrv.fanotes.schulnetz.tamSilentOutcome
import ch.fasrv.fanotes.schulnetz.tamSilentPossible
import ch.fasrv.fanotes.schulnetz.TAM_METHOD_FORM
import ch.fasrv.fanotes.schulnetz.TamPasswordOutcome
import ch.fasrv.fanotes.schulnetz.tamPasswordAttemptAllowed
import ch.fasrv.fanotes.schulnetz.tamPasswordForm
import ch.fasrv.fanotes.schulnetz.tamPasswordOutcome
import ch.fasrv.fanotes.schulnetz.tamCredentialUsable
import ch.fasrv.fanotes.schulnetz.toJson
import ch.fasrv.fanotes.schulnetz.pageToken
import ch.fasrv.fanotes.schulnetz.unloadedPage
import ch.fasrv.fanotes.schulnetz.serverRelinkDue
import ch.fasrv.fanotes.schulnetz.ownReadUrgent
import ch.fasrv.fanotes.schulnetz.serverConfirmsSignOut
import ch.fasrv.fanotes.schulnetz.serverReadFirst
import ch.fasrv.fanotes.schulnetz.serverSnapshotNeeded
import ch.fasrv.fanotes.schulnetz.signInAlertDue
import ch.fasrv.fanotes.schulnetz.afterSilentAttempt
import ch.fasrv.fanotes.schulnetz.silentAttemptAllowed
import ch.fasrv.fanotes.schulnetz.SilentSignInState
import ch.fasrv.fanotes.schulnetz.SilentOutcome
import ch.fasrv.fanotes.schulnetz.serializeChangeHistory
import ch.fasrv.fanotes.schulnetz.recordChanges
import ch.fasrv.fanotes.schulnetz.parseChangeHistory
import ch.fasrv.fanotes.schulnetz.SchulnetzChange
import ch.fasrv.fanotes.schulnetz.parsePlannedAbsences
import ch.fasrv.fanotes.schulnetz.serializePlannedAbsences
import ch.fasrv.fanotes.schulnetz.withOwnExams
import ch.fasrv.fanotes.schulnetz.CombinedSchools
import ch.fasrv.fanotes.schulnetz.ConnectionRegistry
import ch.fasrv.fanotes.schulnetz.PromotionRule
import ch.fasrv.fanotes.schulnetz.SchoolPart
import ch.fasrv.fanotes.schulnetz.promotionRule
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.schulnetz.newPushKey
import ch.fasrv.fanotes.schulnetz.backgroundCheckMinutes
import ch.fasrv.fanotes.schulnetz.BackgroundMode
import ch.fasrv.fanotes.schulnetz.parseSchulnetzInstant
import ch.fasrv.fanotes.schulnetz.ownReadDue
import ch.fasrv.fanotes.schulnetz.foregroundSyncDue
import ch.fasrv.fanotes.schulnetz.SchoolConnection
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.schulnetz.MAX_LEDGER_IDS
import ch.fasrv.fanotes.schulnetz.SettingsSync
import ch.fasrv.fanotes.schulnetz.WebBrowserSession
import ch.fasrv.fanotes.schulnetz.WebPairInfo
import ch.fasrv.fanotes.schulnetz.WebPairOffer
import ch.fasrv.fanotes.schulnetz.mergeReveals
import ch.fasrv.fanotes.schulnetz.gradeTargetId
import ch.fasrv.fanotes.schulnetz.pendingRelinkDue
import ch.fasrv.fanotes.schulnetz.sameSchool
import ch.fasrv.fanotes.schulnetz.settingsSyncAction
import ch.fasrv.fanotes.schulnetz.connectionRouteKey
import ch.fasrv.fanotes.schulnetz.defaultConnectionLabel
import ch.fasrv.fanotes.schulnetz.migrateConnections
import ch.fasrv.fanotes.schulnetz.slotVaultPath
import ch.fasrv.fanotes.schulnetz.tamPersonId
import ch.fasrv.fanotes.schulnetz.tamSchoolRoot
import android.content.Intent
import android.content.Context
import ch.fasrv.fanotes.desk.appendSchoolAssignment
import ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH
import ch.fasrv.fanotes.desk.CalendarDef
import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH
import ch.fasrv.fanotes.desk.isHomeworkEventId
import ch.fasrv.fanotes.desk.homeworkEventId
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.NoteMarkdownLoad
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.loadCalendarMarkdown
import ch.fasrv.fanotes.desk.loadHomeworkMarkdown
import ch.fasrv.fanotes.desk.parseCalendarMarkdown
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.sync.sha256Hex
import ch.fasrv.fanotes.schulnetz.isDemo
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.HypotheticalGrade
import ch.fasrv.fanotes.schulnetz.AlertGate
import ch.fasrv.fanotes.schulnetz.NotifyPrefs
import ch.fasrv.fanotes.schulnetz.NotifySettings
import ch.fasrv.fanotes.schulnetz.storedFields
import ch.fasrv.fanotes.schulnetz.notifySettingsFromPrefs
import ch.fasrv.fanotes.schulnetz.schoolAlertGate
import ch.fasrv.fanotes.schulnetz.RefreshLease
import ch.fasrv.fanotes.schulnetz.SchulnetzGate
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.diffSnapshots
import ch.fasrv.fanotes.schulnetz.fcmTokenNeedsUpload
import ch.fasrv.fanotes.schulnetz.newGradeTargetIds
import ch.fasrv.fanotes.schulnetz.localRefreshLease
import ch.fasrv.fanotes.schulnetz.classifySchulnetzPage
import ch.fasrv.fanotes.schulnetz.extractWebSession
import ch.fasrv.fanotes.schulnetz.normalizeSchoolBase
import ch.fasrv.fanotes.schulnetz.pageUrl
import ch.fasrv.fanotes.schulnetz.sessionIdsFromPage
import ch.fasrv.fanotes.schulnetz.exitUnclean
import ch.fasrv.fanotes.schulnetz.redactLogcatExcerpt
import ch.fasrv.fanotes.schulnetz.redactSchulnetzSecrets
import ch.fasrv.fanotes.schulnetz.SessionProblem
import ch.fasrv.fanotes.schulnetz.SchulnetzTokens
import ch.fasrv.fanotes.schulnetz.WebSession
import ch.fasrv.fanotes.schulnetz.isLoggedInLanding
import ch.fasrv.fanotes.schulnetz.webLoginUrl
import ch.fasrv.fanotes.schulnetz.parseNormalizedSnapshot
import ch.fasrv.fanotes.schulnetz.parseRawSnapshot
import ch.fasrv.fanotes.schulnetz.schulnetzDeviceId
import ch.fasrv.fanotes.schulnetz.toNormalizedJson
import ch.fasrv.fanotes.schulnetz.usesWebsiteSession
import ch.fasrv.fanotes.schulnetz.DiagnosticScenario
import ch.fasrv.fanotes.schulnetz.DiagnosticTrace
import ch.fasrv.fanotes.schulnetz.DeskPrefs
import ch.fasrv.fanotes.schulnetz.GradeBook
import ch.fasrv.fanotes.schulnetz.HiddenLesson
import ch.fasrv.fanotes.schulnetz.changeFromObj
import ch.fasrv.fanotes.schulnetz.isNotificationProbe
import ch.fasrv.fanotes.schulnetz.probeDeviceKey
import ch.fasrv.fanotes.schulnetz.changeIsHidden
import ch.fasrv.fanotes.schulnetz.parseDeskPrefs
import ch.fasrv.fanotes.schulnetz.parseGradeBook
import ch.fasrv.fanotes.schulnetz.parseHiddenLessons
import ch.fasrv.fanotes.schulnetz.serializeDeskPrefs
import ch.fasrv.fanotes.schulnetz.serializeGradeBook
import ch.fasrv.fanotes.schulnetz.serializeHiddenLessons
import ch.fasrv.fanotes.sync.OkHttpSyncTransport
import ch.fasrv.fanotes.sync.SyncApi
import ch.fasrv.fanotes.sync.SyncEngine
import ch.fasrv.fanotes.sync.SyncEngineOptions
import ch.fasrv.fanotes.schulnetz.trustedGradeRead
import ch.fasrv.fanotes.schulnetz.changedGradeTracks
import ch.fasrv.fanotes.schulnetz.prepareAgendaRead
import ch.fasrv.fanotes.schulnetz.parseAgendaBaseline
import ch.fasrv.fanotes.schulnetz.agendaBaselineJson
import ch.fasrv.fanotes.schulnetz.comparison
import ch.fasrv.fanotes.sync.SyncHost
import ch.fasrv.fanotes.sync.SyncScanEntry
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.censusNotes
import ch.fasrv.fanotes.vault.folderChildren
import ch.fasrv.fanotes.vault.folderExists
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.VaultNode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.CoroutineScope
import ch.fasrv.fanotes.sync.retrySoon
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** The occupancy of all rooms; [offline] when it comes from the copy saved on this device. */
data class RoomOccupancyLoad(val occupancy: ch.fasrv.fanotes.schulnetz.RoomOccupancy, val offline: Boolean)

/**
 * [client] is replaceable for tests. Every suspend function the screens call here is main-safe: it does
 * its network and disk work on [Dispatchers.IO] itself (the client refuses to run on the main thread).
 */
class CompanionGraph(private val context: Context, val client: SchulnetzClient = SchulnetzClient()) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    private val secrets = VaultSecrets(context)
    val root: File = File(context.filesDir, "vault").apply { mkdirs() }
    /** The vault's real files: what sync reads and writes. */
    val baseVault: VaultIo = DirectoryVault(root.toPath())

    /**
     * Taken before a note is read to be shown or changed, and before it is moved: the conversion does not replace its
     * files meanwhile. A take can block: never on the main thread.
     */
    val noteGate = ch.fasrv.fanotes.vault.NoteGate()

    /** Working copies of open `.fanote` notes (FANOTE_FORMAT.md 7.2), in app storage that is not backed up. */
    val fanoteWorkspace = ch.fasrv.fanotes.vault.FanoteWorkspace(
        baseVault,
        File(context.noBackupFilesDir, "fanote-work"),
        ch.fasrv.fanotes.vault.FanoteWorkspaceOptions(
            generator = fanoteGenerator(),
            deviceName = { deviceName() },
            writable = { fanoteWritable() },
            maxArchiveBytes = { ch.fasrv.fanotes.sync.syncMaxFileBytes },
            onPacked = { _ ->
                vaultChanges.tryEmit(Unit)
                runCatching { engine.notifyLocalChange() }
            },
            recovery = { noteRecovery },
            onProblem = { _, error -> android.util.Log.w("Kanti+", "fanote session: ${error.javaClass.simpleName}") },
        ),
    )

    /** The vault as the editors see it: the real files, plus the side pages and pictures of open `.fanote` notes. */
    val vault: VaultIo = ch.fasrv.fanotes.vault.FanoteOverlayIo(baseVault) { fanoteWorkspace }
    val store = NoteStore(
        vault,
        deviceName = ::deviceName,
        fanote = fanoteWorkspace,
        // A note created now is an archive when the flag is on and the account is converted (or the vault is local).
        newArchiveGenerator = {
            if (fanoteEnabled() && runCatching { kotlinx.coroutines.runBlocking { ch.fasrv.fanotes.sync.archivesForNewNotes(engine) } }.getOrDefault(false)) fanoteGenerator() else null
        },
        changes = object : ch.fasrv.fanotes.vault.NoteChanges {
            override fun gone(paths: List<String>) = engine.goneHere(paths)
            override fun going(paths: List<String>) = engine.goingFrom(paths)
            override fun stayed(paths: List<String>) = engine.stayedHere(paths)
        },
        awaited = { engine.awaitedPaths() },
    )

    fun fanoteGenerator() = ch.fasrv.fanotes.fanote.FanoteGenerator("Kanti+", BuildConfig.VERSION_NAME, "android")

    /** The `.fanote` flag (Einstellungen → Notizen), default on since beta.5; the toggle turns it off: archives are read-only and nothing is converted. */
    fun fanoteEnabled(): Boolean = prefs.getBoolean(FANOTE_FORMAT_PREF, true)

    fun setFanoteEnabled(on: Boolean) {
        val edit = prefs.edit().putBoolean(FANOTE_FORMAT_PREF, on)
        // When it was switched on: an account undone (reverted) after that is not converted again by this device.
        if (on && !fanoteEnabled()) edit.putLong(FANOTE_FORMAT_SINCE_PREF, System.currentTimeMillis())
        edit.apply()
        scope.launch { runFanoteRollout() }
    }

    /** Archives can be edited: the flag is on, or the account already uses `.fanote` (another device converted it). */
    fun fanoteWritable(): Boolean = fanoteEnabled() || runCatching { engine.state.value.info?.fanote?.usesFanote == true }.getOrDefault(false)

    /** Packs every working copy with edits (leaving a note or the app). */
    /**
     * The background job's work (NotesSyncWorker): `.fanote` working copies are packed first (also those a killed
     * process left), so edits still unpacked when the app went away reach their archives; then one sync cycle when
     * signed in. False when signed out.
     */
    suspend fun backgroundSync(waitForDownloads: Boolean = true): Boolean {
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            runCatching { fanoteWorkspace.recover() }
            packFanotes()
        }
        if (!engine.startIfNeeded()) return false
        engine.syncNow("background")
        // Large files download after the cycle; the job gives them time (what is not done is continued next time).
        if (waitForDownloads) engine.awaitBackgroundDownloads(ch.fasrv.fanotes.sync.BACKGROUND_DOWNLOAD_WAIT_MS)
        return true
    }

    /** Files the user just added go up now, and a job keeps at it when the app is left (see [NotesSyncWork.syncSoon]). */
    fun uploadNow(paths: Collection<String>) {
        engine.notifyFilesAdded(paths)
        NotesSyncWork.syncSoon(context)
    }

    /** The files added and not yet on the server, with their status for the library rows. */
    val uploadWatch: UploadWatch by lazy {
        createUploadWatch(this, context) {
            scope.launch { runCatching { engine.syncNow("manual") } }
            NotesSyncWork.syncSoon(context)
        }
    }

    fun packFanotes() {
        runCatching { fanoteWorkspace.packAll() }
    }

    /** Packs the working copies that are due (idle 10 s, or open for 2 minutes). */
    fun packDueFanotes() {
        for (path in runCatching { fanoteWorkspace.duePacks() }.getOrDefault(emptyList())) {
            runCatching { fanoteWorkspace.pack(path) }
        }
        runCatching { fanoteWorkspace.settleTimes() }
    }

    /** A vault file a viewer loads by path (a worksheet picture): from an open `.fanote` working copy when it lives there. */
    fun vaultFile(relative: String): File =
        (vault as? ch.fasrv.fanotes.vault.FanoteOverlayIo)?.sessionFileOf(relative) ?: root.resolve(relative)

    /** The file a PDF viewer reads: the PDF itself, or the `document.pdf` the open working copy holds. */
    fun pdfFileOf(path: String): File =
        fanoteWorkspace.sessionIfOpen(path)?.let { it.treeFile(it.pdfTreePath) } ?: root.resolve(path)

    val fanoteRolloutStatus = MutableStateFlow<ch.fasrv.fanotes.sync.FanoteRolloutStatus?>(null)
    private val fanoteRolloutLock = kotlinx.coroutines.sync.Mutex()
    /** How long the conversion waits before trying notes open in an editor again (tests shorten it). */
    @Volatile internal var fanoteBusyWaitMs = 10_000L
    /** A note saved more recently than this waits too (0 in tests, which convert what they just wrote). */
    @Volatile internal var fanoteQuietMs = ch.fasrv.fanotes.vault.MIGRATION_QUIET_MS

    /** Says when the next round of the conversion is due. */
    internal val listsBesideArchives = ch.fasrv.fanotes.sync.ListsBesideArchives { baseVault }

    /** Kanti+'s notes convert like the tablet's (see FanoteRollout): only with the flag on. */
    suspend fun runFanoteRollout() {
        if (!fanoteEnabled()) {
            fanoteRolloutStatus.value = ch.fasrv.fanotes.sync.FanoteRolloutStatus.FlagOff
            return
        }
        if (!fanoteRolloutLock.tryLock()) return
        try {
            packFanotes()
            val signedIn = engine.currentSession() != null
            val rollout = ch.fasrv.fanotes.sync.FanoteRollout(
                api = if (signedIn) syncApi else null,
                session = { engine.currentSession() },
                migration = { lease ->
                    ch.fasrv.fanotes.vault.FanoteMigration(
                        baseVault,
                        File(context.noBackupFilesDir, "fanote-migration").apply { mkdirs() },
                        fanoteGenerator(),
                        deviceName = { deviceName() },
                        lease = lease,
                        // The sync learns every file the conversion removes or writes back (FANOTE-REVIEW-1 blocker 1).
                        hooks = ch.fasrv.fanotes.sync.syncHooksFor(engine),
                        // A note editor holds its paths in [busy] from opening to closing; the planner hold (a setting
                        // that may stay on for good) only keeps the sync away and must not stop the conversion.
                        inUse = { path -> busy.heldByOtherThan(PLANNER_HOLD_OWNER, path) },
                        busyWaitMs = fanoteBusyWaitMs,
                        quietMs = fanoteQuietMs,
                        gate = noteGate,
                        exclusive = { path, action -> fanoteWorkspace.alone(path, action) },
                        rename = { path, name -> store.rename(path, name) },
                        awaited = { engine.awaitedPaths() },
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
                flagOnSince = { prefs.getLong(FANOTE_FORMAT_SINCE_PREF, 0L) },
            )
            fanoteRolloutStatus.value = try {
                rollout.step()
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                ch.fasrv.fanotes.sync.FanoteRolloutStatus.Stopped(error.javaClass.simpleName)
            }
            vaultChanges.tryEmit(Unit)
        } finally {
            fanoteRolloutLock.unlock()
        }
    }

    /**
     * Edits a killed process left in working copies go into their archives; then due packs run every few seconds while the
     * app is open and for [UPKEEP_AFTER_LEAVING_MS] after it was left (longer than any pack waits). In a process that only
     * runs for a push, a widget or a job nothing can be edited, so no timer runs there.
     */
    fun startFanoteUpkeep() {
        scope.launch {
            runCatching { fanoteWorkspace.recover() }
            launch {
                foreground.first { it }
                kotlinx.coroutines.delay(20_000)
                while (true) {
                    foreground.first { it }
                    runFanoteRollout()
                    // Notes left open in an editor are tried again in a few minutes, not at the next hourly round.
                    listsBesideArchives.pause(soon = fanoteRolloutStatus.value.retrySoon())
                }
            }
            while (true) {
                foreground.first { it }
                var leftFor = 0L
                while (leftFor < UPKEEP_AFTER_LEAVING_MS) {
                    kotlinx.coroutines.delay(UPKEEP_STEP_MS)
                    packDueFanotes()
                    leftFor = if (foreground.value) 0L else leftFor + UPKEEP_STEP_MS
                }
            }
        }
    }

    private fun managedText(legacy: String): String? = ch.fasrv.fanotes.vault.readManagedNoteText(vault, legacy)

    /** Held over every read-and-write of the task and calendar notes, by the app's edits and by the sync (see [host]). */
    internal val plannerLock = Any()

    /** An edit of the task or calendar note: no sync result can land between its read and its write. */
    private fun <T> editingPlanner(path: String, action: () -> T): T = noteGate.holding(path) { synchronized(plannerLock, action) }

    private fun writeManaged(legacy: String, text: String) {
        // A PDF or page called like the list gives the name back first; if it cannot, nothing is saved and the screen says so.
        ch.fasrv.fanotes.vault.clearListName(vault, legacy) { path, name ->
            check(!busy.heldByOtherThan(PLANNER_HOLD_OWNER, path))
            store.rename(path, name)
        }
        // The working copy of the archive is packed and `note.md` rewritten in one locked step (no save in between).
        ch.fasrv.fanotes.vault.writeManagedNoteClosing(fanoteWorkspace, vault, legacy, text, fanoteGenerator(), isoNow(), fanoteWritable())
    }
    val vaultId: String = fingerprint(root.absolutePath)
    /** Text files open for editing; a sign-in waits until their text is saved (see CompanionModel.settleEdits). */
    internal val openTextFiles = java.util.concurrent.CopyOnWriteArraySet<TextFileController>()
    /** Paths the sync leaves alone, per owner (open editors, the planner hold); owners never clear each other's. */
    val busy = ch.fasrv.fanotes.sync.BusyPaths()
    /** Edits that could not be saved into the vault, kept in app storage (see NoteRecovery). */
    val noteRecovery = ch.fasrv.fanotes.vault.NoteRecovery(File(context.filesDir, "note-recovery"))
    val textRecovery = TextRecovery(File(context.filesDir, "text-recovery"))
    /** For small preferences of a screen (see [RecoveryList]). */
    val appContext: Context get() = context.applicationContext
    val snapshot = MutableStateFlow(SchulnetzSnapshot())
    val link = MutableStateFlow(SchulnetzLinkState())
    private val realMensaStore by lazy { MensaStore(File(context.filesDir, "mensa.json"), client) }
    /** Tests replace the store so no request leaves the process. */
    @Volatile internal var mensaStoreOverride: MensaStore? = null
    val mensaStore: MensaStore get() = mensaStoreOverride ?: realMensaStore
    /** Tests switch this off so a UI test never reaches the commute server. */
    @Volatile internal var commuteRequestsAllowed = true
    /** Pendelstrecken: routes and boards of the shown connection's Kanti+ identity (see CommuteStore). */
    val commute by lazy {
        CommuteStore(
            dir = File(context.filesDir, "commute"),
            client = client,
            auth = { check(commuteRequestsAllowed) { "commute requests are switched off" }; schoolAuth() },
            readAccount = { prefs.getString(COMMUTE_ACCOUNT_PREF, "").orEmpty() },
            writeAccount = { id -> prefs.edit().apply { if (id == null) remove(COMMUTE_ACCOUNT_PREF) else putString(COMMUTE_ACCOUNT_PREF, id) }.apply() },
            onBoard = { CommuteWidget.update(context) },
            waiting = { session -> !session.guest && current().routesWaiting() },
        )
    }
    val schulnetzLog = SchulnetzLog(File(context.filesDir, "schulnetz"))
    val trail = DiagnosticTrail()
    val browser = SchulnetzBrowser(context, schulnetzLog)
    val gate = SchulnetzGate()
    val loginRequests = MutableSharedFlow<Intent>(extraBufferCapacity = 1)
    val notices = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val vaultChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    /** Local document search over the Notes library (PDF text, OCR, transcripts). See docs/DOCUMENT_SEARCH.md. */
    val docSearch by lazy { DocSearchService(context, GraphDocIndexHost(context, this), scope) }
    /** Set once the app asked the document search for its forced library walk in this process (see MainActivity.onStart). */
    val firstLibraryWalk = java.util.concurrent.atomic.AtomicBoolean(false)
    fun localAccess(): Boolean = prefs.getBoolean("local-access", false)
    fun setLocalAccess(enabled: Boolean) { prefs.edit().putBoolean("local-access", enabled).apply() }
    private val pushLock = Mutex()
    private val booted = CompletableDeferred<Unit>()
    fun onboardingVersion(): Int = prefs.getInt(ONBOARDING_PREF, 0)
    fun markOnboardingSeen() { prefs.edit().putInt(ONBOARDING_PREF, ONBOARDING_VERSION).apply() }
    fun snowfall(): Boolean = prefs.getBoolean(SNOWFALL_PREF, false)
    fun setSnowfall(enabled: Boolean) { prefs.edit().putBoolean(SNOWFALL_PREF, enabled).apply() }
    fun notifyTipDismissed(): Boolean = prefs.getBoolean(NOTIFY_TIP_PREF, false)
    fun setNotifyTipDismissed() { prefs.edit().putBoolean(NOTIFY_TIP_PREF, true).apply() }
    fun diagnosticMode(): Boolean = prefs.getBoolean(DIAGNOSTIC_MODE_PREF, false)
    fun setDiagnosticMode(enabled: Boolean) {
        prefs.edit().putBoolean(DIAGNOSTIC_MODE_PREF, enabled).apply()
        if (enabled) DiagnosticTrace.noteEnabled() else DiagnosticTrace.enabled = false
    }
    fun diagnosticScenario(): String = prefs.getString(DIAGNOSTIC_SCENARIO_PREF, DiagnosticScenario.OFF.id()).orEmpty()
    fun setDiagnosticScenario(id: String) {
        prefs.edit().putString(DIAGNOSTIC_SCENARIO_PREF, DiagnosticScenario.fromId(id).id()).apply()
    }
    /** Restores recording after process start. Does nothing while the mode is off. */
    fun restoreDiagnosticTrace() {
        if (diagnosticMode()) DiagnosticTrace.noteEnabled()
    }
    /** Stops recording and forgets the chosen scenario. Does not touch the school cache. */
    fun clearDiagnosticLocal() {
        DiagnosticTrace.clear()
        DiagnosticTrace.enabled = false
        prefs.edit()
            .putBoolean(DIAGNOSTIC_MODE_PREF, false)
            .putString(DIAGNOSTIC_SCENARIO_PREF, DiagnosticScenario.OFF.id())
            .apply()
    }
    /** This device in sync and in conflict copies. */
    fun deviceName(): String = prefs.getString("device-name", null)?.ifBlank { null } ?: "Kanti+"
    fun plannerHold(): Boolean = prefs.getBoolean(PLANNER_HOLD_PREF, false)
    fun setPlannerHold(hold: Boolean) {
        prefs.edit().putBoolean(PLANNER_HOLD_PREF, hold).apply()
        busy.set(PLANNER_HOLD_OWNER, if (hold) PLANNER_HOLD_PATHS else emptySet())
    }
    /**
     * Keep calendar and desk settings on this device until the user agrees to upload them.
     * Tasks are not held: the sync engine merges Hausaufgaben.md task by task, so nothing is lost.
     */
    fun armPlannerHold(): Boolean {
        val events = runCatching { calendar().events.isNotEmpty() }.getOrDefault(true)
        val deskCustom = vault.exists(DESK_PATH) && runCatching { deskPrefs() != DeskPrefs(theme = themeId()) }.getOrDefault(true)
        val hold = events || deskCustom
        if (hold) setPlannerHold(true)
        return hold
    }
    fun releasePlannerHold() = setPlannerHold(false)
    private val stateDir = File(context.filesDir, "sync-state").apply { mkdirs() }

    /**
     * Kanti+ sends its own UI language, so the server's messages match the app (unless a request sets one), and says
     * it reads and writes `.fanote` (FANOTE-SERVER-API.md 1).
     */
    private val syncApi = SyncApi(
        OkHttpSyncTransport(defaultHeaders = { mapOf("Accept-Language" to AppLanguage.acceptLanguage()) }),
        clientHeader = { ch.fasrv.fanotes.sync.syncClientHeader("kantiplus", BuildConfig.VERSION_NAME, "android", listOf(ch.fasrv.fanotes.sync.FANOTE_CAPABILITY)) },
    )

    val engine: SyncEngine = SyncEngine(
        syncApi,
        SyncEngineOptions(
            platform = "android-phone",
            deviceName = ::deviceName,
            automatic = { true },
            isPathBusy = { path -> path in busy },
            onApplied = { written, removed ->
                listsBesideArchives.applied(written)
                vaultChanges.tryEmit(Unit)
                // Downloads and deletions reach the search index also while Kanti+ is closed (background sync).
                runCatching { docSearch.onVaultChanged(written + removed) }
            },
            onLocalChange = { runCatching { docSearch.onVaultChanged() } },
            onDiagnostic = schulnetzLog::info,
            // Large files (PDFs, big archives) follow after the notes, streamed here and resumable, never in memory.
            downloadDirectory = { File(context.cacheDir, "sync-downloads") },
        ),
    )

    /** True once the cached snapshot was read (or found missing). Until then screens show placeholders. */
    val snapshotReady = MutableStateFlow(false)
    private val foreground = MutableStateFlow(false)

    /*
     * School connections. The registry lists them; each has a SchoolSession keyed by its storage
     * slot. With no connection yet, the original slot still has a session (not in the registry), so a
     * fresh install and every screen work as before; the first connection made takes that slot.
     */
    private val globalPrefs: android.content.SharedPreferences get() = prefs
    private val registryLock = Any()
    val connections = MutableStateFlow(ConnectionRegistry())
    /** The own sign-in state of every listed connection, by id. */
    val connectionLinks = MutableStateFlow<Map<String, SchulnetzLinkState>>(emptyMap())
    private val sessions = java.util.concurrent.ConcurrentHashMap<String, SchoolSession>()
    private val browsers = java.util.concurrent.ConcurrentHashMap<String, SchulnetzBrowser>()
    /** The session showing a visible login right now; the login activity reports back to it. */
    @Volatile private var loginSession: SchoolSession? = null

    private fun loadRegistry(): ConnectionRegistry {
        val stored = prefs.getString(CONNECTIONS_PREF, null)
        val legacyConnected = prefs.getBoolean("school-linked", false) || prefs.contains("web-session") ||
            snapshotFile(context).let { it.isFile && it.length() > 2 } || vault.exists(LOCAL_TOKEN_PATH)
        val registry = migrateConnections(stored, prefs.getString("schulnetz-base", null), legacyConnected, newConnectionId(), isoNow())
        if (stored == null && registry.connections.isNotEmpty()) prefs.edit().putString(CONNECTIONS_PREF, registry.toJson()).commit()
        return registry
    }

    private fun saveRegistry(next: ConnectionRegistry) {
        synchronized(registryLock) {
            prefs.edit().putString(CONNECTIONS_PREF, next.toJson()).putString(ACTIVE_SLOT_PREF, next.active?.slot ?: PRIMARY_SLOT).commit()
            connections.value = next
        }
        for (connection in next.connections) sessions[connection.slot]?.connection = connection
    }

    /** The session of a slot, created on first use. */
    fun sessionFor(slot: String): SchoolSession = sessions.getOrPut(slot) {
        val connection = connections.value.bySlot(slot) ?: placeholderConnection(slot)
        SchoolSession(connection).also(::watch)
    }

    /** Sessions of every registered connection, the shown one first. */
    fun sessions(): List<SchoolSession> {
        val registry = connections.value
        val ordered = listOfNotNull(registry.active) + registry.connections.filter { it.id != registry.active?.id }
        return ordered.map { sessionFor(it.slot) }
    }

    /** The connection the app shows, or the original slot while nothing is connected. */
    fun current(): SchoolSession = sessionFor(connections.value.active?.slot ?: PRIMARY_SLOT)

    fun sessionById(id: String): SchoolSession? = connections.value.byId(id)?.let { sessionFor(it.slot) }

    private fun placeholderConnection(slot: String) = SchoolConnection(
        id = PLACEHOLDER_ID, provider = SchoolProvider.SCHULNETZ, label = "Schulnetz",
        baseUrl = normalizeSchoolBase(prefs.getString("schulnetz-base", null) ?: AKSA) ?: AKSA, slot = slot,
    )

    /** Mirrors the shown session, or all of them together, into [snapshot] and [link], which the screens observe. */
    private fun watch(session: SchoolSession) {
        scope.launch { session.snapshot.collect { if (shows(session)) mirrorSnapshot() } }
        scope.launch { session.link.collect { connectionLinks.update { known -> known + (session.id to it) }; if (shows(session)) mirrorLink() } }
    }

    private fun shows(session: SchoolSession): Boolean =
        connections.value.let { if (it.showsAll) it.bySlot(session.slot) != null else session.slot == (it.active?.slot ?: PRIMARY_SLOT) }

    /** Every connection in list order: the order of the combined view, whichever one is active. */
    private fun listedSessions(): List<SchoolSession> = connections.value.connections.map { sessionFor(it.slot) }

    /** The combined view while the app shows all schools together, else null. Built anew only when a school's data changed. */
    @Volatile private var combined: CombinedSchools? = null
    private val mirrorLock = Any()

    private fun mirrorSnapshot() = synchronized(mirrorLock) {
        if (demoActive()) return@synchronized
        if (!connections.value.showsAll) {
            combined = null
            snapshot.value = current().snapshot.value
            return@synchronized
        }
        val parts = listedSessions().map { SchoolPart(it.slot, it.connection.label, it.snapshot.value) }
        val known = combined
        val same = known != null && known.parts.size == parts.size && known.parts.zip(parts).all { (a, b) -> a.slot == b.slot && a.label == b.label && a.snapshot === b.snapshot }
        val view = if (same) known else CombinedSchools(parts)
        combined = view
        snapshot.value = view.snapshot
    }

    private fun mirrorLink() = synchronized(mirrorLock) {
        if (demoActive()) return@synchronized
        link.value = if (!connections.value.showsAll) current().link.value else combinedLink(
            current().link.value,
            listedSessions().map { it.connection.label to it.link.value },
        )
    }

    private fun mirrorShown() { mirrorSnapshot(); mirrorLink() }

    /** The combined view for a write; built here when the first mirror has not run yet. */
    private fun view(): CombinedSchools? {
        if (!connections.value.showsAll || demoActive()) return null
        return combined ?: run { mirrorSnapshot(); combined }
    }

    /** The school a course of the combined view belongs to; empty while one school is shown. */
    fun schoolOfCourse(courseKey: String): String = view()?.labelOfCourse(courseKey).orEmpty()

    /** The promotion rule that applies to a course: the one of its school. */
    fun promotionRuleOfCourse(courseKey: String): PromotionRule {
        val registry = connections.value
        val connection = view()?.slotOf(courseKey)?.let(registry::bySlot) ?: registry.active
        return connection?.promotionRule() ?: PromotionRule.POINTS
    }

    fun setPromotionRule(id: String, rule: PromotionRule) = saveRegistry(connections.value.withPromotion(id, rule))
    fun setOneAverage(on: Boolean) = saveRegistry(connections.value.copy(oneAverage = on))

    /** [items] by school while several are shown, else one group without a name. */
    fun <T> bySchool(items: List<T>, courseKey: (T) -> String): List<ch.fasrv.fanotes.schulnetz.SchoolGroup<T>> =
        view()?.bySchool(items, courseKey) ?: listOf(ch.fasrv.fanotes.schulnetz.SchoolGroup("", items))

    /** Absence points of [shown]; of several schools only the one with a quota counts. */
    fun absenceTally(shown: SchulnetzSnapshot): ch.fasrv.fanotes.schulnetz.AbsenceTally =
        combinedOf(shown)?.absenceTally() ?: ch.fasrv.fanotes.schulnetz.absenceTally(shown)

    fun provisionalTally(shown: SchulnetzSnapshot, planned: List<PlannedAbsence>, day: java.time.LocalDate): ch.fasrv.fanotes.schulnetz.ProvisionalTally =
        combinedOf(shown)?.provisionalTally(planned, day) ?: ch.fasrv.fanotes.schulnetz.provisionalTally(shown, planned, day)

    /** The combined view [shown] came from, when it did. */
    private fun combinedOf(shown: SchulnetzSnapshot): CombinedSchools? = combined?.takeIf { it.snapshot === shown }

    /** A notice of the connection [id], with its ids as the screens show them. */
    fun shownLink(id: String, link: ch.fasrv.fanotes.schulnetz.NotifyLink): ch.fasrv.fanotes.schulnetz.NotifyLink =
        connections.value.byId(id)?.let { view()?.shownLink(it.slot, link) } ?: link

    /** Switches the shown connection. Every connection keeps syncing in the background. */
    fun activateConnection(id: String) {
        val before = connections.value
        val next = before.activate(id)
        if (next == before && before.activeId == id) return
        saveRegistry(next)
        mirrorShown()
        NextLessonWidget.update(context)
        // Routes belong to a Kanti+ identity: the other connection has its own list.
        if (before.active?.id != next.active?.id) reloadCommute()
    }

    /** Shows all connections together; the routes of the active one stay. */
    fun showAllConnections() {
        val next = connections.value.showAll()
        if (next == connections.value) return
        saveRegistry(next)
        mirrorShown()
        NextLessonWidget.update(context)
    }

    private fun reloadCommute(fetch: Boolean = true) {
        commute.clearLocal()
        CommuteWidget.update(context)
        if (fetch && !demoActive()) scope.launch { commute.refresh(force = true, withRoutes = true) }
    }

    private var commuteOwnerWatch: kotlinx.coroutines.Job? = null

    /** The saved routes are shown to the identity they were read as only: they go when the account changes. */
    private fun watchCommuteOwner() {
        if (commuteOwnerWatch != null) return
        commuteOwnerWatch = scope.launch {
            engine.state.map { it.account?.accountId }.distinctUntilChanged().collect {
                runCatching { dropForeignRoutes() }.onFailure(schulnetzLog::error)
            }
        }
    }

    private suspend fun dropForeignRoutes() {
        // What was held back waited for the identity that was there: the one there now asks anew.
        if (commute.state.value.moving) {
            reloadCommute(fetch = withContext(Dispatchers.IO) { current().knownAccountId() } != null)
            return
        }
        val owner = prefs.getString(COMMUTE_ACCOUNT_PREF, "").orEmpty()
        if (owner.isEmpty()) {
            // Nothing is saved on the phone (the session had expired, or a sign-out without an own identity): an
            // account that is there again brings its routes. Never without an identity: asking would make a new guest.
            if (engine.state.value.account == null || demoActive()) return
            if (withContext(Dispatchers.IO) { current().knownAccountId() } != null) scope.launch { commute.refresh(force = true, withRoutes = true) }
            return
        }
        val now = withContext(Dispatchers.IO) { current().knownAccountId() }
        // Without an identity yet nothing is asked: asking would make a new guest.
        if (owner != now) reloadCommute(fetch = now != null)
    }

    fun renameConnection(id: String, label: String) {
        saveRegistry(connections.value.rename(id, label))
        // The combined view names the schools.
        mirrorShown()
        NextLessonWidget.update(context)
    }

    /** Bumped when settings or hidden grades of a connection changed from the browser side. */
    val sharedChanges = MutableStateFlow(0)

    /** Bumped when the stored change history ("Änderungen") of a connection grew. */
    val historyTick = MutableStateFlow(0)
    private fun sharedChanged() { sharedChanges.value = sharedChanges.value + 1 }

    /*
     * Kanti+ im Browser: the browser shows a code, the user approves it here for some connections.
     * Each connection joins the pairing with its own server identity; the last one finishes it.
     */
    suspend fun webPairInfo(code: String): WebPairInfo = withContext(Dispatchers.IO) {
        if (demoActive()) throw DemoModeException()
        // Any connection that already has a server identity can look the code up.
        val asker = sessions().firstOrNull { it.serverShared() } ?: current()
        client.webPairInfo(asker.schoolAuth(), code)
    }

    /** Shares the connections with [ids] (in list order) with the browser behind [code]. */
    suspend fun approveWebPair(code: String, ids: List<String>) = withContext(Dispatchers.IO) {
        if (demoActive()) throw DemoModeException()
        val chosen = sessions().filter { it.id in ids }
        require(chosen.isNotEmpty())
        gate.exclusive("web-pair") {
            chosen.forEachIndexed { index, session -> session.joinWebPairing(code, finish = index == chosen.lastIndex) }
        }
        rearmSchoolDelivery()
    }

    /** Gets a code from the server and joins the connections with [ids] to it; the browser enters the code later. */
    suspend fun offerWebPair(ids: List<String>): WebPairOffer = withContext(Dispatchers.IO) {
        if (demoActive()) throw DemoModeException()
        val chosen = sessions().filter { it.id in ids }
        require(chosen.isNotEmpty())
        val asker = sessions().firstOrNull { it.serverShared() } ?: current()
        val offer = client.webPairOffer(asker.schoolAuth())
        gate.exclusive("web-pair") {
            chosen.forEachIndexed { index, session -> session.joinWebPairing(offer.code, finish = index == chosen.lastIndex) }
        }
        rearmSchoolDelivery()
        offer
    }

    /** Browsers per connection id; a connection that could not be asked is left out. */
    suspend fun webBrowsers(): Map<String, List<WebBrowserSession>> = withContext(Dispatchers.IO) {
        if (demoActive()) return@withContext emptyMap()
        sessions().mapNotNull { session ->
            runCatching { session.id to session.webBrowsers() }.onFailure { schulnetzLog.error(it) }.getOrNull()
        }.toMap()
    }

    suspend fun revokeWebBrowser(connectionId: String, sessionId: String) = withContext(Dispatchers.IO) {
        val session = sessionById(connectionId) ?: return@withContext
        session.revokeWebBrowser(sessionId)
    }

    /**
     * Starts a new connection. It is only listed once its first sign-in worked; a cancelled sign-in
     * leaves nothing behind ([discardPending]).
     */
    fun beginConnection(provider: SchoolProvider, baseUrl: String): SchoolSession {
        val (_, added) = connections.value.add(provider, "", baseUrl, newConnectionId(), isoNow())
        // A further school whose lists "Delete my Kanti+ data" left gets its place, and so its lists, back. Its sign-in,
        // cookies and data are gone; a disconnect still waiting there keeps the place until it is through.
        val kept = keptListsSlot(baseUrl)?.takeIf {
            added.slot != PRIMARY_SLOT && connections.value.bySlot(it) == null && !pending.containsKey(it) &&
                SlotPrefs(globalPrefs, it).getString(DISCONNECT_WAITING_PREF, null) == null
        }
        val planned = if (kept != null) added.copy(slot = kept) else added
        val session = if (planned.slot == PRIMARY_SLOT) sessionFor(PRIMARY_SLOT).also { it.connection = planned }
            else SchoolSession(planned).also { sessions[planned.slot] = it; watch(it) }
        pending[planned.slot] = planned
        session.prepareNew(baseUrl)
        return session
    }

    private val pending = java.util.concurrent.ConcurrentHashMap<String, SchoolConnection>()

    /** Tests only: the account's sign-in without AndroidKeyStore, which Robolectric does not have. */
    @Volatile internal var accountAuthOverride: SchoolAuth? = null

    /** The intranet a TAM read talks to (by connection slot); tests put an invented one in its place. */
    @Volatile internal var tamTransport: (String) -> TamTransport = ::OkHttpTamTransport

    /** Lists a connection after its first successful sign-in, and shows it. */
    internal fun registerConnection(session: SchoolSession) {
        val registry = connections.value
        if (registry.bySlot(session.slot) != null) {
            pending.remove(session.slot)
            return
        }
        val planned = pending.remove(session.slot) ?: session.connection
        // The original slot's placeholder becomes a real connection with an id of its own.
        val connection = if (planned.id == PLACEHOLDER_ID) planned.copy(id = newConnectionId(), label = defaultConnectionLabel(planned.provider, session.baseUrl()), baseUrl = session.baseUrl(), createdAt = isoNow()) else planned
        session.connection = connection
        val next = registry.listed(connection)
        saveRegistry(next)
        mirrorShown()
        NextLessonWidget.update(context)
        if (registry.active?.id != next.active?.id) reloadCommute()
        rearmSchoolDelivery()
    }

    /** Forgets a connection whose first sign-in was cancelled. */
    internal fun discardPending(session: SchoolSession) {
        if (pending.remove(session.slot) == null) return
        if (connections.value.bySlot(session.slot) != null) return
        session.wipeStorage(keepLists = true)
        // The original slot goes back to its Schulnetz placeholder, so the next sign-in is not for the cancelled school.
        if (session.slot != PRIMARY_SLOT) sessions.remove(session.slot) else session.connection = placeholderConnection(PRIMARY_SLOT)
    }

    /**
     * Removes a connection: its server identity and server data, session, cookies, caches,
     * notifications and settings. Other connections are untouched. [history]: what the confirmed dialog said.
     */
    suspend fun removeConnection(id: String, history: UnlinkHistory) = removeConnection(id, history, keepLists = false)

    private suspend fun removeConnection(id: String, history: UnlinkHistory, keepLists: Boolean) {
        val connection = connections.value.byId(id) ?: return
        val session = sessionFor(connection.slot)
        // What the lists hold as this school leaves; a question about it has nothing to ask any more.
        session.noteListsSeen()
        if (connection.slot == PRIMARY_SLOT) synchronized(schoolFilesLock) {
            listsMemory.forgetQuestion()
            listsQuestion.value = null
        }
        gate.exclusive("remove-connection") { session.forgetEverything(history, keepLists) }
        saveRegistry(connections.value.remove(id))
        scheduleDisconnectResend()
        // The original slot keeps a session; it becomes the unlisted Schulnetz placeholder again.
        if (connection.slot != PRIMARY_SLOT) sessions.remove(connection.slot) else sessions[PRIMARY_SLOT]?.connection = placeholderConnection(PRIMARY_SLOT)
        mirrorShown()
        rearmSchoolDelivery()
        NextLessonWidget.update(context)
    }

    /*
     * The lists of the first connection after a change of school: see PutAwayLists.kt. The lists themselves are the only
     * ones in use, always; nothing here changes them without the user's word.
     */
    private val listsMemory = ListsMemory(prefs)

    /** An open question about the lists, the school they were at and the one connected now; null while it may not be asked. */
    val listsQuestion = MutableStateFlow<Pair<String, String>?>(null)

    /** Counts what "Put away" and "Bring back" changed, so the screens read the lists again. */
    val listsChanged = MutableStateFlow(0)

    /** Putting away did not work: the question waits for the next start or the next sign-in. */
    @Volatile private var listsAskLater = false

    /** How long "Put away" waits for its copy to reach the account. Tests make it short. */
    @Volatile internal var copyUploadWaitMs = COPY_UPLOAD_WAIT_MS

    /** Held while lists are put away: a second tap does not make a second copy, and nothing is asked meanwhile. */
    private val puttingAway = kotlinx.coroutines.sync.Mutex()

    /** Blank without a FaNotes account; null while a stored sign-in is not loaded. */
    private fun listsAccount(): String? {
        (accountAuthOverride?.accountId ?: engine.state.value.account?.accountId)?.let { return it }
        return if (runCatching { secrets.read() }.getOrElse { return null } == null) "" else null
    }

    /** The first sync of the account has brought everything: only then is it known what the lists hold. */
    private fun listsSettled() = listsAccount() != null && engine.state.value.let { it.account == null || it.lastSyncAt != null && it.foreignVault == null }

    /** The school of the first connection, null without one. */
    private fun connectedSchool(): String? = if (connections.value.bySlot(PRIMARY_SLOT) == null) null else sessionFor(PRIMARY_SLOT).baseUrl()

    /** What the lists hold, on the way to being noted as [school]'s. */
    internal class SeenLists(val school: String, val account: String, val entries: Map<String, String>)

    /** Whether what the lists hold now may be noted as the connected school's: not while they are another school's. */
    private fun mayNote(school: String, account: String): Boolean {
        val noted = listsMemory.school ?: return true
        return listsMemory.account != account || sameSchool(noted, school) && listsMemory.asking == null && !listsMemory.elsewhere
    }

    internal fun seenNow(): SeenLists? = synchronized(schoolFilesLock) {
        if (demoActive() || !listsSettled()) return null
        val account = listsAccount() ?: return null
        val school = connectedSchool() ?: return null
        if (!mayNote(school, account)) return null
        SeenLists(school, account, listEntries(vault))
    }

    internal fun noteSeen(seen: SeenLists): Unit = synchronized(schoolFilesLock) {
        // Only while nothing changed since [seenNow] looked.
        if (listsAccount() != seen.account || connectedSchool()?.let { sameSchool(it, seen.school) } != true || !mayNote(seen.school, seen.account)) return
        listsMemory.belongTo(seen.school, seen.account, seen.entries)
    }

    /**
     * The further slot whose lists "Delete my Kanti+ data" left for [school]. While the vault is not another account's,
     * one noted under another sign-in also counts while its files are in it: signed out, any account's; signed in, one
     * noted without an account.
     */
    private fun keptListsSlot(school: String): String? {
        val account = listsAccount() ?: return null
        listsMemory.keptSlot(account, school)?.let { return it }
        if (engine.state.value.foreignVault != null) return null
        val others = if (account.isEmpty()) listsMemory.keptSlots(school) else listOfNotNull(listsMemory.keptSlot("", school))
        return others.firstOrNull(::hasSlotLists)
    }

    private fun hasSlotLists(slot: String): Boolean = SLOT_LIST_PATHS.any { vault.exists(slotVaultPath(slot, it)) }

    /** Writes the lists of the further slot [slot] as a copy to bring back. False when they could not be read or written. */
    private fun copySlotLists(slot: String, school: String): Boolean = runCatching {
        val slotFiles = object : VaultIo by vault {
            override fun read(path: String) = vault.read(slotVaultPath(slot, path))
        }
        val at = java.time.Instant.now()
        val copy = copyOfLists(slotFiles, null, school, at) ?: return@runCatching
        vault.write(newCopyPath(school, at), copy.stringify().encodeToByteArray())
        engine.notifyLocalChange()
        listsDidChange()
    }.onFailure(schulnetzLog::error).isSuccess

    /**
     * A school with kept lists connected as the first one, which has its own place for lists: they are offered as a copy
     * to bring back.
     */
    private fun copyKeptLists(school: String) {
        val slot = keptListsSlot(school)?.takeIf { connections.value.bySlot(it) == null } ?: return
        if (copySlotLists(slot, school)) listsMemory.forgetKept(slot)
    }

    /** The user's sign-in at [address] in the first slot worked. */
    private fun listsSchoolConnected(address: String) {
        synchronized(schoolFilesLock) {
            if (demoActive()) return
            val account = listsAccount() ?: return
            listsAskLater = false
            copyKeptLists(address)
            listsMemory.connected(address, account)
        }
        updateListsQuestion()
    }

    fun updateListsQuestion(): Unit = synchronized(schoolFilesLock) {
        // What was noted while signed out is the account's once its first sync is through, and no later account's.
        if (listsSettled()) listsAccount()?.takeIf { it.isNotEmpty() }?.let { account ->
            // Where a newer place takes an older one's, the older lists stay reachable as a copy.
            listsMemory.claimKept(account, ::hasSlotLists) { older, school ->
                connections.value.bySlot(older) != null || copySlotLists(older, school)
            }
        }
        listsQuestion.value = openListsQuestion()
    }

    private fun openListsQuestion(): Pair<String, String>? {
        val asking = listsMemory.asking ?: return null
        val old = listsMemory.school ?: return null
        if (demoActive() || listsAskLater || puttingAway.isLocked || !listsSettled()) return null
        if (listsAccount() != listsMemory.account) {
            // For another account nothing known here counts.
            listsMemory.forgetQuestion()
            return null
        }
        if (connectedSchool()?.let { sameSchool(it, asking) } != true) return null
        val seen = listsMemory.seen()
        if (listEntries(vault).none { (ref, hash) -> seen[ref] == hash }) {
            // Nothing that could be put away: the lists are the new school's from here on.
            listsMemory.belongTo(asking, listsMemory.account, emptyMap())
            return null
        }
        return old to asking
    }

    /** "Keep", also when the question is closed without an answer: the lists stay, as the new school's. */
    fun keepLists() {
        synchronized(schoolFilesLock) {
            val asking = listsMemory.asking ?: return
            listsMemory.belongTo(asking, listsMemory.account, emptyMap())
            listsQuestion.value = null
        }
        scope.launch { runCatching { sessionFor(PRIMARY_SLOT).noteListsSeen() }.onFailure(schulnetzLog::error) }
    }

    /**
     * "Put away": a dated copy first, then the entries in it leave the lists. [onlySeen], the answer to the question:
     * only what this phone saw at the old school and nothing changed since. False: a step failed and nothing was removed.
     */
    suspend fun putListsAway(onlySeen: Boolean): Boolean = withContext(Dispatchers.IO) {
        if (!puttingAway.tryLock()) return@withContext true
        val done = try {
            listsQuestion.value = null
            putAway(onlySeen)
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: Exception) {
            schulnetzLog.error(error)
            false
        } finally {
            puttingAway.unlock()
        }
        if (!done) listsAskLater = true
        updateListsQuestion()
        done
    }

    private suspend fun putAway(onlySeen: Boolean): Boolean {
        if (demoActive() || !listsSettled()) return false
        val account = listsAccount() ?: return false
        val school = listsMemory.school?.takeIf { listsMemory.account == account } ?: connectedSchool().orEmpty()
        val at = java.time.Instant.now()
        val copy = synchronized(schoolFilesLock) { copyOfLists(vault, if (onlySeen) listsMemory.seen() else null, school, at) }
        if (copy != null) {
            val path = newCopyPath(school, at)
            val bytes = copy.stringify().encodeToByteArray()
            check(!vault.exists(path))
            vault.write(path, bytes)
            var removing = false
            try {
                val safe = vault.read(path)?.contentEquals(bytes) == true && (account.isEmpty() || uploaded(path, bytes, account))
                if (!safe) return false
                synchronized(schoolFilesLock) {
                    if (listsAccount() != account) return false
                    removing = true
                    removeCopied(vault, copy)
                }
            } finally {
                // Failed or cancelled with the lists untouched: the copy is taken back.
                if (!removing && listsAccount() == account) dropCopy(path)
            }
            engine.notifyLocalChange()
        }
        synchronized(schoolFilesLock) {
            val now = connectedSchool()
            if (now != null) listsMemory.belongTo(now, account, emptyMap()) else listsMemory.forgetQuestion()
        }
        listsDidChange()
        return true
    }

    /** Whether the account's server accepted exactly [bytes] at [path]: the sync's record of that upload has their hash. */
    private suspend fun uploaded(path: String, bytes: ByteArray, account: String): Boolean {
        engine.notifyLocalChange()
        val cycle = scope.async { engine.syncNow() }
        withTimeoutOrNull(copyUploadWaitMs) { cycle.join() }
        if (engine.state.value.account?.accountId != account) return false
        val file = File(stateDir, fingerprint(vaultId) + ".json")
        val state = runCatching { parseJson(file.readText()) as? JsonValue.Obj }.getOrNull() ?: return false
        val record = state.obj("files")?.obj(path) ?: return false
        return state.string("accountId") == account && (record.double("revision") ?: 0.0) > 0 && record.string("sha256") == sha256Hex(bytes)
    }

    /** Takes back a copy made for lists that then stayed. */
    private fun dropCopy(path: String) {
        runCatching {
            engine.goingFrom(listOf(path))
            vault.delete(path)
            engine.goneHere(listOf(path))
        }.onFailure(schulnetzLog::error)
    }

    internal fun putAwayLists(): List<PutAwayCopy> = putAwayCopies(root)

    /** Whether there is anything "Put lists away" would take. */
    fun hasLists(): Boolean = listEntries(vault).isNotEmpty()

    /** Adds what the copy at [path] holds and the lists lack. The copy stays. False when it could not be read or written. */
    suspend fun bringBackLists(path: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            synchronized(schoolFilesLock) { bringBackCopy(vault, parseJson(vault.read(path)!!.decodeToString()) as JsonValue.Obj) }
        }.onSuccess { changed ->
            if (changed) {
                engine.notifyLocalChange()
                listsDidChange()
            }
        }.onFailure(schulnetzLog::error).isSuccess
    }

    private fun listsDidChange() {
        listsChanged.update { it + 1 }
        NextLessonWidget.update(context)
    }

    /*
     * Disconnects the server has not confirmed. They are kept per slot, also of a connection removed since, and sent
     * again at every refresh, in the foreground and by DisconnectWorker.
     */

    private fun slotsWith(key: String): List<String> = globalPrefs.all.keys.filter { it == key || it.startsWith("$key@") }.map { it.removePrefix(key).removePrefix("@") }

    private fun waitingSessions(): List<SchoolSession> = slotsWith(DISCONNECT_WAITING_PREF).map(::sessionFor)

    /** A push of a connection the user disconnected or removed: its notices are not shown and nothing is done for it. */
    private fun disconnectedRoute(route: String?): Boolean = !route.isNullOrBlank() && waitingSessions().any { session -> session.waitingDisconnects().any { it.route == route } }

    private val disconnectState = MutableStateFlow(DisconnectNotice.NONE)
    val disconnectNotice: StateFlow<DisconnectNotice> get() = disconnectState

    suspend fun updateDisconnectNotice() {
        val waiting = waitingSessions()
        disconnectState.value = when {
            waiting.any { it.canSendDisconnect() } -> DisconnectNotice.WAITING
            waiting.isNotEmpty() -> DisconnectNotice.NEEDS_ACCOUNT
            slotsWith(CONNECTED_AGAIN_PREF).isNotEmpty() -> DisconnectNotice.CONNECTED_AGAIN
            else -> DisconnectNotice.NONE
        }
    }

    /** A disconnect still waits: for the server, or for its FaNotes account. */
    fun disconnectWaits(): Boolean = slotsWith(DISCONNECT_WAITING_PREF).isNotEmpty()

    /** True when something is still waiting that only the network or the server holds up: it is then sent again. */
    private suspend fun scheduleDisconnectResend(): Boolean {
        updateDisconnectNotice()
        val retry = disconnectState.value == DisconnectNotice.WAITING
        if (retry) enqueueDisconnectResend(context)
        return retry
    }

    /** Sends the waiting disconnects. False when one still waits for the server. */
    suspend fun sendWaitingDisconnects(): Boolean {
        if (demoActive() || slotsWith(DISCONNECT_WAITING_PREF).isEmpty()) return true
        awaitBoot()
        withContext(Dispatchers.IO) {
            gate.exclusive("disconnect-resend") {
                for (session in waitingSessions()) runCatching { session.sendDisconnects(fresh = false) }.onFailure { schulnetzLog.error(it) }
            }
        }
        updateDisconnectNotice()
        return disconnectState.value != DisconnectNotice.WAITING
    }

    /*
     * The app's school API. Screens act on the connection they show; background work (resume
     * refresh, pushes, fallback checks) covers every connection.
     */
    fun baseUrl(): String = current().baseUrl()
    fun setBaseUrl(value: String) = current().setBaseUrl(value)
    fun notifySettings(): NotifySettings = current().notifySettings().let { own ->
        // Shown together, one school that hides new marks hides them in the common list too.
        if (connections.value.showsAll) own.copy(guessGrades = listedSessions().any { it.notifySettings().guessGrades }) else own
    }
    /** Shown together, the schools also share their alert settings: one switch, one meaning. */
    fun setNotifySettings(settings: NotifySettings) =
        (if (connections.value.showsAll && !demoActive()) listedSessions() else listOf(current())).forEach { it.setNotifySettings(settings) }
    fun unrevealedGradeIds(): Set<String> {
        val view = view() ?: return current().unrevealedGradeIds()
        return listedSessions().filter { it.notifySettings().guessGrades }.flatMapTo(HashSet()) { session -> session.unrevealedGradeIds().map { view.shownTarget(session.slot, it) } }
    }
    fun changeHistory(): List<SchulnetzChange> {
        val view = view() ?: return current().changeHistory()
        val known = listedSessions().flatMap { session ->
            session.changeHistory().map { change ->
                change.copy(
                    targetId = change.targetId.split(',').joinToString(",") { view.shownTarget(session.slot, it) },
                    targetIds = change.targetIds.map { view.shownTarget(session.slot, it) },
                    courseId = view.shownCourse(session.slot, change.courseId),
                )
            }
        }
        return known.sortedByDescending { it.at }
    }
    fun addUnrevealedGrades(ids: Collection<String>) {
        val view = view() ?: return current().addUnrevealedGrades(ids)
        ids.mapNotNull(view::ownTarget).groupBy({ it.first }, { it.second }).forEach { (slot, own) -> sessionFor(slot).addUnrevealedGrades(own) }
    }
    fun revealGrade(id: String) {
        val view = view() ?: return current().revealGrade(id)
        view.ownTarget(id)?.let { (slot, own) -> sessionFor(slot).revealGrade(own) }
            // No longer in any list: whoever still hides it forgets it.
            ?: listedSessions().forEach { it.revealGrade(id) }
    }
    private fun <T> perSlot(read: (SchoolSession) -> T): Map<String, T> = listedSessions().associate { it.slot to read(it) }
    /** Writes only the schools whose part changed, so one edit is one file and one sync. */
    private fun <T> saveChanged(next: Map<String, T>, stored: Map<String, T>, write: (SchoolSession, T) -> Unit) =
        next.forEach { (slot, value) -> if (stored[slot] != value) write(sessionFor(slot), value) }

    /*
     * Edits of a school's lists. Each is one change, bound to the schools the screen showed when it was made and applied
     * to what their files hold when it is written: a switch in between moves nothing, and what a sync brought stays.
     */
    private val schoolFilesLock = Any()
    /** Further slots whose files were wiped. Guarded by [schoolFilesLock]. */
    private val wipedSlots = HashSet<String>()

    /** The schools the lists on screen belong to now. */
    fun schoolView(): SchoolView {
        val shown = view()
        // A school removed a moment ago may still be in the combined snapshot: it is none of them any more.
        val schools = shown?.parts?.mapNotNull { part -> connections.value.bySlot(part.slot)?.let { part.slot to it.id } }
            ?: current().let { listOf(it.slot to it.id) }
        return SchoolView(shown != null, schools, shown)
    }

    /** [view] with the ids of the newest snapshot, while the same schools are shown. */
    fun refreshed(view: SchoolView): SchoolView {
        val now = schoolView()
        return if (now.sameSchools(view)) SchoolView(view.together, view.schools, now.translation, view.read) else view
    }

    /** A school of a view that is still there. A removed one's files are not written again, by itself or for another. */
    private fun stillThere(slot: String, id: String): Boolean {
        if (slot in wipedSlots) return false
        // An edit made before any school was connected belongs to the first slot's files, whoever connects there.
        return connections.value.bySlot(slot)?.id == id || slot == PRIMARY_SLOT && id == PLACEHOLDER_ID
    }

    private fun there(view: SchoolView): Map<String, SchoolSession> =
        view.schools.filter { (slot, id) -> stillThere(slot, id) }.associate { (slot) -> slot to sessionFor(slot) }

    internal fun schoolLists(): SchoolLists {
        val view = schoolView()
        val sessions = view.schools.map { (slot) -> sessionFor(slot) }
        val read = sessions.associate { it.slot to SchoolFiles(it.hypothetical(), it.gradeBook(), it.hiddenLessons(), it.plannedAbsences()) }
        val shown = view.translation
        val own = read.values.firstOrNull() ?: SchoolFiles()
        return SchoolLists(
            view = SchoolView(view.together, view.schools, shown, read),
            hypothetical = shown?.guesses(read.mapValues { it.value.hypothetical }) ?: own.hypothetical,
            gradeBook = shown?.book(read.mapValues { it.value.gradeBook }) ?: own.gradeBook,
            hidden = shown?.hidden(read.mapValues { it.value.hidden }) ?: own.hidden,
            planned = shown?.planned(read.mapValues { it.value.planned }) ?: own.planned,
            colors = sessions.asReversed().fold(emptyMap()) { all, session -> all + session.subjectColors() },
        )
    }

    private fun <T> editSchools(
        view: SchoolView,
        read: (SchoolSession) -> T,
        loaded: (SchoolFiles) -> T,
        write: (SchoolSession, T) -> Unit,
        join: CombinedSchools.(Map<String, T>) -> T,
        split: CombinedSchools.(T, Map<String, T>) -> Map<String, T>,
        change: (T) -> T,
    ): Boolean = synchronized(schoolFilesLock) {
        val there = there(view)
        if (there.isEmpty()) return@synchronized false
        // A removed school keeps what the screen read: its entries are then not taken for new ones of another school.
        val stored = view.schools.associate { (slot) -> slot to (there[slot]?.let(read) ?: loaded(view.read[slot] ?: SchoolFiles())) }
        val shown = view.translation
        val next = if (shown == null) stored.mapValues { change(it.value) } else shown.split(change(shown.join(stored)), stored)
        for ((slot, session) in there) next[slot]?.takeIf { it != stored[slot] }?.let { write(session, it) }
        // False when a changed part belongs to a school that is gone: that change was not stored.
        view.schools.none { (slot) -> slot !in there && next[slot] != stored[slot] }
    }

    fun editHypothetical(view: SchoolView, change: (List<HypotheticalGrade>) -> List<HypotheticalGrade>) = editSchools(
        view, { it.hypothetical() }, { it.hypothetical }, { session, part -> session.saveHypothetical(part) },
        { guesses(it) }, { next, stored -> splitGuesses(next, stored) }, change)

    fun editGradeBook(view: SchoolView, change: (GradeBook) -> GradeBook) = editSchools(
        view, { it.gradeBook() }, { it.gradeBook }, { session, part -> session.saveGradeBook(part) },
        { book(it) }, { next, stored -> splitBook(next, stored) }, change)

    fun editHiddenLessons(view: SchoolView, change: (List<HiddenLesson>) -> List<HiddenLesson>) = editSchools(
        view, { it.hiddenLessons() }, { it.hidden }, { session, part -> session.saveHiddenLessons(part) },
        { hidden(it) }, { next, stored -> splitHidden(next, stored) }, change)

    fun editPlannedAbsences(view: SchoolView, change: (List<PlannedAbsence>) -> List<PlannedAbsence>) = editSchools(
        view, { it.plannedAbsences() }, { it.planned }, { session, part -> session.savePlannedAbsences(part) },
        { planned(it) }, { next, stored -> splitPlanned(next, stored) }, change)

    fun setSubjectColor(view: SchoolView, subject: String, color: String): Unit = synchronized(schoolFilesLock) {
        there(view).values.forEach { it.setSubjectColor(subject, color) }
    }

    /** False when no school of [view] is there any more, so nothing was stored. */
    fun setNotifySettings(view: SchoolView, settings: NotifySettings): Boolean = synchronized(schoolFilesLock) {
        there(view).values.onEach { it.setNotifySettings(settings) }.isNotEmpty()
    }

    fun hypothetical(): List<HypotheticalGrade> = view()?.guesses(perSlot { it.hypothetical() }) ?: current().hypothetical()
    fun saveHypothetical(grades: List<HypotheticalGrade>) {
        val view = view() ?: return current().saveHypothetical(grades)
        val stored = perSlot { it.hypothetical() }
        saveChanged(view.splitGuesses(grades, stored), stored) { session, part -> session.saveHypothetical(part) }
    }
    fun gradeBook(): GradeBook = view()?.book(perSlot { it.gradeBook() }) ?: current().gradeBook()
    fun saveGradeBook(book: GradeBook) {
        val view = view() ?: return current().saveGradeBook(book)
        val stored = perSlot { it.gradeBook() }
        saveChanged(view.splitBook(book, stored), stored) { session, part -> session.saveGradeBook(part) }
    }
    fun subjectColors(): Map<String, String> =
        if (view() == null) current().subjectColors() else listedSessions().asReversed().fold(emptyMap()) { all, session -> all + session.subjectColors() }
    fun setSubjectColor(subject: String, color: String) =
        (if (view() == null) listOf(current()) else listedSessions()).forEach { it.setSubjectColor(subject, color) }
    fun hiddenLessons(): List<HiddenLesson> = view()?.hidden(perSlot { it.hiddenLessons() }) ?: current().hiddenLessons()
    fun saveHiddenLessons(rules: List<HiddenLesson>) {
        val view = view() ?: return current().saveHiddenLessons(rules)
        val stored = perSlot { it.hiddenLessons() }
        saveChanged(view.splitHidden(rules, stored), stored) { session, part -> session.saveHiddenLessons(part) }
    }
    fun plannedAbsences(): List<PlannedAbsence> = view()?.planned(perSlot { it.plannedAbsences() }) ?: current().plannedAbsences()
    fun savePlannedAbsences(items: List<PlannedAbsence>) {
        val view = view() ?: return current().savePlannedAbsences(items)
        val stored = perSlot { it.plannedAbsences() }
        saveChanged(view.splitPlanned(items, stored), stored) { session, part -> session.savePlannedAbsences(part) }
    }
    fun lastCheckAt(): Long = current().lastCheckAt()
    fun lastCheckError(): String = current().lastCheckError()
    fun nextCheckAt(): Long = current().nextCheckAt()
    fun debugHtml(): String = current().debugHtml()
    fun schoolDisconnected(): Boolean = current().schoolDisconnected()
    /** The connection [id] the screen showed, also when another is shown by now; null once it is removed. */
    private fun sessionShown(id: String): SchoolSession? = current().takeIf { it.id == id } ?: sessionById(id)
    fun disconnectSchool(serverDropped: Boolean = false, id: String = current().id) { sessionShown(id)?.disconnectSchool(serverDropped) }
    /** The user's disconnect of the connection [id] (see [SchoolSession.disconnectOnServer]). */
    suspend fun disconnectOnServer(history: UnlinkHistory, id: String = current().id): Boolean =
        sessionShown(id)?.disconnectOnServer(history, remove = false) ?: false
    /**
     * What disconnecting the shown connection, or removing the connection [id], asks the server to keep. A dialog
     * takes it once, when it opens, and passes it on: a status read in between changes neither the text nor the request.
     */
    fun unlinkChoice(signedIn: Boolean, id: String? = null): UnlinkHistory =
        if (id == null) current().unlinkChoice(signedIn)
        else connections.value.byId(id)?.let { sessionFor(it.slot).unlinkChoice(signedIn) } ?: UnlinkHistory.NONE
    /** The changed and deleted grades the FaNotes account keeps (the account belongs to the first connection). */
    suspend fun keptGrades(): List<ch.fasrv.fanotes.schulnetz.GradeTrack> = sessionFor(PRIMARY_SLOT).keptGrades()
    suspend fun deleteGradeHistory() = sessionFor(PRIMARY_SLOT).deleteGradeHistory()
    fun clearLoginPrompt() = current().clearLoginPrompt()
    suspend fun schoolAuth(): SchoolAuth = withContext(Dispatchers.IO) { current().schoolAuth() }
    /** The school and account the commute routes on screen belong to. */
    fun commuteOwner(): Pair<String, String?> = current().id to engine.state.value.account?.accountId
    /** False once another school or account is in use. Signing in from none keeps the routes, so that is no change. */
    fun stillCommuteOwner(owner: Pair<String, String?>): Boolean {
        val (school, account) = owner
        return (school == PLACEHOLDER_ID || school == current().id) && (account == null || account == engine.state.value.account?.accountId)
    }
    /** The Alte Kanti's identity for its class and room plans, also when another school is the active one of the common view. */
    private suspend fun aksaAuth(): SchoolAuth =
        (if (connections.value.showsAll) listedSessions().firstOrNull { it.link.value.linked && ch.fasrv.fanotes.schulnetz.isAksaBase(it.baseUrl()) } else null)?.schoolAuth() ?: schoolAuth()
    /** Other classes and rooms of the Alte Kanti; empty (not available) for any other connection. */
    suspend fun classTimetables(): ch.fasrv.fanotes.schulnetz.ClassTimetableSummary = withContext(Dispatchers.IO) { client.classTimetables(aksaAuth()) }
    suspend fun classTimetable(code: String): ch.fasrv.fanotes.schulnetz.ClassWeek = withContext(Dispatchers.IO) { client.classTimetable(aksaAuth(), code) }
    suspend fun roomTimetable(room: String): ch.fasrv.fanotes.schulnetz.RoomWeek = withContext(Dispatchers.IO) { client.roomTimetable(aksaAuth(), room) }
    /**
     * The occupancy of every room for the free-room finder. The answer is cached next to the class PDFs; without a
     * connection the saved copy is used ([RoomOccupancyLoad.offline]) and only when there is none does this throw.
     */
    suspend fun roomOccupancy(): RoomOccupancyLoad = withContext(Dispatchers.IO) {
        val file = java.io.File(java.io.File(context.cacheDir, "class-timetables"), "room-occupancy.json")
        val fresh = runCatching { client.roomOccupancyBody(aksaAuth()) }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }
        val body = fresh.getOrNull()
        if (body != null) {
            runCatching {
                file.parentFile?.mkdirs()
                val temporary = java.io.File(file.parentFile, file.name + ".part")
                temporary.writeText(body)
                if (!temporary.renameTo(file)) temporary.delete()
            }
            RoomOccupancyLoad(checkNotNull(ch.fasrv.fanotes.schulnetz.parseRoomOccupancy(body)), offline = false)
        } else {
            val saved = runCatching { ch.fasrv.fanotes.schulnetz.parseRoomOccupancy(file.readText()) }.getOrNull()
                ?: throw (fresh.exceptionOrNull() ?: java.io.IOException("no occupancy"))
            RoomOccupancyLoad(saved, offline = true)
        }
    }
    /** Favourite and hidden rooms of the free-room finder: local to this device, never sent anywhere. */
    fun freeRoomFavourites(): Set<String> = prefs.getStringSet("free_rooms_favourites", emptySet()).orEmpty().toSet()
    fun saveFreeRoomFavourites(rooms: Set<String>) = prefs.edit().putStringSet("free_rooms_favourites", rooms).apply()
    fun freeRoomHidden(): Set<String> = prefs.getStringSet("free_rooms_hidden", emptySet()).orEmpty().toSet()
    fun saveFreeRoomHidden(rooms: Set<String>) = prefs.edit().putStringSet("free_rooms_hidden", rooms).apply()
    /** The class page PDF in the cache dir; a file from the same upload is reused. */
    suspend fun classTimetableFile(code: String, uploadedAt: String): java.io.File = withContext(Dispatchers.IO) {
        val directory = java.io.File(context.cacheDir, "class-timetables")
        val file = java.io.File(directory, ch.fasrv.fanotes.schulnetz.classPdfCacheName(code, uploadedAt))
        if (!file.isFile || file.length() < 8) {
            // Older uploads are of no use any more.
            directory.listFiles()?.filter { it.name.endsWith("-$code.pdf") || it.name.endsWith(".part") }?.forEach { it.delete() }
            client.classTimetablePdf(aksaAuth(), code, file)
        }
        file
    }
    val viewingSession: Boolean get() = loginSession?.viewingSession == true
    fun consumeOauthPermit(): Boolean = loginSession?.consumeOauthPermit() == true
    fun finishVisibleLogin(session: WebSession?) { (loginSession ?: current()).finishVisibleLogin(session) }
    fun finishTamLogin(signedIn: Boolean, html: String = "", method: String = "", hosts: List<String> = emptyList(), credential: TamCredential? = null) { (loginSession ?: current()).finishTamLogin(signedIn, html, method, hosts, credential) }
    /** The user name of the password the connection signing in to TAM keeps (the same user's new password replaces it without asking). */
    fun tamSavedUserForLogin(): String? = (loginSession ?: current()).tamSavedUser()
    /** The slot whose WebView profile the open sign-in page must use. */
    fun loginSlot(): String = (loginSession ?: current()).slot
    fun loginBaseUrl(): String = (loginSession ?: current()).baseUrl()
    fun loginProvider(): SchoolProvider = (loginSession ?: current()).connection.provider

    /** Signs in to the shown connection, or to [session] (a new or listed connection). */
    suspend fun runVisibleLogin(caller: String, session: SchoolSession = sessionToSignIn(), address: String? = null) = session.runVisibleLogin(caller, address)

    /** Shown together, "sign in again" means the school that asks for it. */
    fun sessionToSignIn(): SchoolSession =
        (if (connections.value.showsAll) listedSessions().firstOrNull { it.link.value.needsReauth } else null) ?: current()

    /** Refreshes every connection, the shown one first. */
    suspend fun refreshSchulnetz(caller: String = "unspecified") {
        val all = sessions().ifEmpty { listOf(current()) }
        for (session in all) session.refreshSchulnetz(caller)
        // After the reads: a server that does not answer must not hold them up.
        sendWaitingDisconnects()
    }

    /**
     * The server's own sign-in ended ("reauth" push for [route]). The phone repairs it silently when its
     * own sign-in still works; it asks the user only when signing in silently really failed.
     */
    suspend fun healServerSignOut(route: String?) {
        awaitBoot()
        if (disconnectedRoute(route)) { sendWaitingDisconnects(); return }
        val target = sessions().firstOrNull { !route.isNullOrBlank() && it.routeKey() == route } ?: current()
        target.healAfterServerSignOut("reauth-push")
    }

    /** Refreshes what the app shows: one connection, or all of them in the common view. */
    suspend fun refreshShown(caller: String) {
        var failed: Exception? = null
        for (session in if (connections.value.showsAll) listedSessions() else listOf(current())) {
            try { session.refreshSchulnetz(caller) } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                // One school that is down does not keep the other one from being read.
                failed = failed ?: error
            }
        }
        failed?.let { throw it }
    }

    /**
     * New school changes after a push. [route] names the connection (fanotes-site sends it); without
     * one (older server, fallback check) every server-linked connection is asked.
     */
    suspend fun pullChangeDelta(route: String? = null): Boolean {
        if (disconnectedRoute(route)) { sendWaitingDisconnects(); return true }
        val all = sessions().ifEmpty { listOf(current()) }.filter { it.connection.provider == SchoolProvider.SCHULNETZ }
        val targets = if (route.isNullOrBlank()) all else all.filter { it.routeKey() == route }.ifEmpty { all }
        var ok = true
        for (session in targets) if (!session.pullChangeDelta()) ok = false
        if (ok && targets.isNotEmpty()) markSynced()
        // After the pulls: a server that does not answer must not hold up a grade.
        sendWaitingDisconnects()
        return ok
    }

    fun backgroundRefresh(): BackgroundMode = backgroundMode(context)
    fun setBackgroundRefresh(mode: BackgroundMode) {
        setBackgroundMode(context, mode)
        if (engine.state.value.account != null) runCatching { NotesSyncWork.schedule(context) }
    }
    fun backgroundCheckMinutesNow(): Long = backgroundCheckMinutes(backgroundMode(context), pushTrusted(context))
    fun pushReadyNow(): Boolean = pushReady(context)

    /** This install's push key, made once. Pushes carry their notices sealed with it (openPushPayload). */
    fun pushKey(): String = synchronized(this) {
        prefs.getString(PUSH_KEY_PREF, null)?.takeIf { it.length == 44 }
            ?: newPushKey().also { prefs.edit().putString(PUSH_KEY_PREF, it).commit() }
    }

    /**
     * The notices a push carried (already opened): shown at once, before any request, so a new grade is
     * on the screen as soon as the push arrives. The pull that follows moves the change cursor; shown
     * ids keep it from showing them twice.
     */
    suspend fun showPushedChanges(route: String?, json: String) {
        // Not after [awaitBoot]: that opens the FaNotes account and its list of notes, which a notice does not need. Only
        // with several connections may the account be needed to tell which one the push is for.
        val target = pushTarget(route) ?: run { awaitBoot(); pushTarget(route) } ?: return
        // The saved school data is needed only to hide a new grade and to set up the list of known grades.
        if (target.notifySettings().guessGrades || !gradeLedgerFile(context, target.slot).isFile) snapshotReady.first { it }
        target.showPushedChanges(json)
    }

    private suspend fun pushTarget(route: String?): SchoolSession? {
        if (disconnectedRoute(route)) return null
        val all = sessions().ifEmpty { listOf(current()) }.filter { it.connection.provider == SchoolProvider.SCHULNETZ }
        return all.singleOrNull() ?: all.firstOrNull { !route.isNullOrBlank() && it.routeKey() == route }
    }

    /** True while a foreground sync runs: the screens show "Aktualisiere…", never a blocking loader. */
    val syncing = MutableStateFlow(false)

    /** When the last sync succeeded ("Aktualisiert 14:32"). */
    val lastSyncOk = MutableStateFlow(prefs.getLong(LAST_SYNC_OK_PREF, 0L))
    private val foregroundRunning = java.util.concurrent.atomic.AtomicBoolean(false)

    private fun markSynced() {
        val now = System.currentTimeMillis()
        prefs.edit().putLong(LAST_SYNC_OK_PREF, now).apply()
        lastSyncOk.value = now
    }

    /**
     * Opening or returning to the app (and pull-to-refresh with [force]). The cached data is already on
     * screen. Every connection first takes the server's change feed and snapshot (about a second); a
     * connection reads Schulnetz itself only when [ownReadDue] says so, or when [force] asks for it on the
     * shown connection. Skipped when a successful sync finished less than 30 seconds ago.
     */
    suspend fun syncOnForeground(caller: String, force: Boolean = false): Boolean {
        // Skipped (debounced, or one already runs and its result is about to show): nothing failed.
        if (!force && !foregroundSyncDue(lastSyncOk.value, System.currentTimeMillis(), foregroundRunning.get())) return true
        if (!foregroundRunning.compareAndSet(false, true)) return true
        syncing.value = true
        try {
            awaitBoot()
            val shown = current()
            val all = sessions().ifEmpty { listOf(shown) }
            var ok = true
            // The shown connection first, so the screen updates first.
            for (session in listOf(shown) + all.filter { it !== shown }) {
                if (!session.syncForeground(caller, ownRead = force && shows(session))) ok = false
            }
            if (ok) markSynced()
            // On its own: the spinner does not wait for it.
            scope.launch { sendWaitingDisconnects() }
            return ok
        } finally {
            syncing.value = false
            foregroundRunning.set(false)
        }
    }

    /** The FaNotes account belongs to connection one: its school data moves to a guest before sign-out. */
    suspend fun detachKeepingSchool() = sessionFor(PRIMARY_SLOT).detachKeepingSchool()

    /** After the FaNotes account was deleted on the server, connection one's school data there is gone too. */
    fun forgetSchoolOfDeletedAccount() = sessionFor(PRIMARY_SLOT).forgetSchoolOfDeletedAccount()

    /** "Delete my Kanti+ data": every connection's server identity and data, and the device copies. */
    suspend fun deleteKantiData() {
        commute.discardWaiting()
        val listed = connections.value.connections
        // Hidden on any of the schools stays hidden: the next connection does not ask, and a mark seen cannot be hidden again.
        val hidesMarks = (listed.map { sessionFor(it.slot) } + sessionFor(PRIMARY_SLOT)).any { it.notifySettings().guessGrades }
        // Deleting the data keeps nothing (these are guest identities, which never keep any).
        // Their own lists stay, as the dialog says, and each school finds them when it is added again.
        sessionFor(PRIMARY_SLOT).noteListsSeen()
        synchronized(schoolFilesLock) {
            listsMemory.forgetQuestion()
            listsQuestion.value = null
        }
        val account = listsAccount()
        for (connection in listed.filter { it.slot != PRIMARY_SLOT }) {
            val school = sessionFor(connection.slot).baseUrl()
            // Noted first: killed in between, no lists are left that nothing points to.
            if (account != null) listsMemory.keepSlot(account, school, connection.slot)
            removeConnection(connection.id, UnlinkHistory.NONE, keepLists = true)
        }
        sessionFor(PRIMARY_SLOT).deleteKantiData(hidesMarks)
        commute.clearLocal()
        forgetSchoolTraces()
        CommuteWidget.update(context)
        val remaining = connections.value.connections.filter { it.slot != PRIMARY_SLOT }
        // As after removing it: kept, the old id would name a school that is gone, and nothing edited would be stored.
        sessions[PRIMARY_SLOT]?.connection = placeholderConnection(PRIMARY_SLOT)
        saveRegistry(ConnectionRegistry(remaining, remaining.firstOrNull()?.id.orEmpty()))
        mirrorShown()
        rearmSchoolDelivery()
        NextLessonWidget.update(context)
    }

    /** What the schools left beside their own storage: notices still shown, saved pages, exported logs, cached plans. */
    private fun forgetSchoolTraces() {
        val notices = context.getSystemService(android.app.NotificationManager::class.java)
        notices.activeNotifications
            .filter { shown -> shown.notification.channelId.orEmpty().let { it.startsWith("schulnetz-") || it == CompanionAlerts.COMMUTE_CHANNEL } }
            .forEach { notices.cancel(it.tag, it.id) }
        schulnetzLog.forgetPages()
        for (name in SHARED_SCHOOL_FILES) File(File(context.cacheDir, "share"), name).delete()
        File(context.cacheDir, "class-timetables").deleteRecursively()
    }

    /** Notices of a connection carry its name once there is more than one connection. */
    internal fun alertScopeOf(session: SchoolSession): AlertScope =
        AlertScope(session.slot, session.id, session.connection.label, labelled = connections.value.connections.size > 1)

    suspend fun alertScopeForRoute(route: String?): AlertScope =
        sessions().firstOrNull { !route.isNullOrBlank() && it.routeKey() == route }?.alerts ?: current().alerts

    internal fun browserFor(slot: String): SchulnetzBrowser =
        if (slot == PRIMARY_SLOT) browser else browsers.getOrPut(slot) { SchulnetzBrowser(context, schulnetzLog, slot) }

    /** Push delivery runs while any connection is linked; TAM connections refresh on the device. */
    internal fun rearmSchoolDelivery() {
        if (sessions().any { it.schoolLinked() }) configurePushDelivery(context) else cancelSchoolDelivery(context)
        armTamRefresh(context, connections.value.connections.any { it.provider == SchoolProvider.TAM })
    }

    /**
     * TAM has no server push: its connections are read on the device by the check chain (see Push.kt). Each
     * connection reads on its own; one that fails does not stop the next. [light] reads only what is due soon.
     */
    suspend fun refreshTamConnections(caller: String, light: Boolean = true) {
        for (session in sessions().filter { it.connection.provider == SchoolProvider.TAM }) {
            try {
                session.refreshSchulnetz((if (light) "tam-check:" else "tam-full:") + caller)
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Throwable) {
                schulnetzLog.error(error)
            }
        }
    }

    fun hasTamConnection(): Boolean = connections.value.connections.any { it.provider == SchoolProvider.TAM }

    /** Delay to the next TAM check: today's lessons and holidays of the TAM connections decide the rhythm. */
    fun tamNextCheckDelayMs(): Long {
        val now = java.time.ZonedDateTime.now(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE)
        val today = now.toLocalDate().toString()
        val snapshots = sessions().filter { it.connection.provider == SchoolProvider.TAM }.map { it.snapshot.value }
        val lessons = snapshots.any { snap -> snap.events.any { it.isLesson() && it.start.startsWith(today) } }
        val holiday = snapshots.isNotEmpty() && snapshots.all { snap -> snap.vacations.any { today >= it.start.take(10) && today <= it.end.ifBlank { it.start }.take(10) } }
        return ch.fasrv.fanotes.schulnetz.tamNextCheckMs(now, lessons, holiday && !lessons, backgroundMode(context))
    }

    private fun newConnectionId(): String {
        val bytes = ByteArray(6).also { java.security.SecureRandom().nextBytes(it) }
        return bytes.joinToString("") { "%02x".format(it) }
    }

    /**
     * Account statistics (AccountStats.kt): the time notes are open here goes to `.fanotes/stats/<id>.json`, synced
     * with the FaNotes account; the Statistik screen shows the sum of all devices. Kanti+ had no statistics before,
     * so there is nothing to import.
     */
    val accountStats: ch.fasrv.fanotes.desk.AccountStatsRecorder by lazy {
        ch.fasrv.fanotes.desk.AccountStatsRecorder(
            vault,
            ch.fasrv.fanotes.desk.loadOrCreateAccountStatsDevice(File(context.noBackupFilesDir, "account-stats-device")),
            "phone",
            onWritten = { engine.notifyLocalChange() },
        )
    }
    private val accountStatsLastSyncAtStart: String? = engine.state.value.lastSyncAt

    init {
        if (plannerHold()) busy.set(PLANNER_HOLD_OWNER, PLANNER_HOLD_PATHS)
        engine.attach(host())
        scope.launch {
            engine.state.collect { state ->
                // Signed in, this device creates its stats file only after a finished cycle (it may come back from the account).
                if (!accountStats.canCreate && ch.fasrv.fanotes.desk.AccountStatsRecorder.mayCreate(state, accountStatsLastSyncAtStart)) {
                    accountStats.canCreate = true
                    accountStats.flush()
                }
            }
        }
        connections.value = loadRegistry()
        scope.launch {
            // The end of the first sync may let an open question be asked.
            engine.state.map { Triple(it.account?.accountId, it.lastSyncAt, it.foreignVault) }.distinctUntilChanged()
                .collect { runCatching { updateListsQuestion() }.onFailure(schulnetzLog::error) }
        }
        scope.launch {
            try {
                // The shown connection is one of the registered ones: each cache is read and parsed once, not twice.
                for (session in (sessions() + current()).distinct()) session.loadCache()
                mirrorShown()
                if (demoActive()) showDemo()
            } finally {
                snapshotReady.value = true
            }
        }
        // Once the account is loaded: what still waits from an earlier run is sent again.
        scope.launch { awaitBoot(); scheduleDisconnectResend() }
    }

    /*
     * Demo mode: invented school data for app review and for trying Kanti+ without Schulnetz.
     * The demo snapshot lives in memory only. While it is on, no Schulnetz page, no Kanti+ server
     * call and no push registration runs: schoolAuth() and ensureGuest() refuse, and the refresh,
     * push and upload paths return early. It can only start without a school link or FaNotes account.
     */
    fun demoActive(): Boolean = prefs.getBoolean(DEMO_PREF, false)

    fun canStartDemo(): Boolean = connections.value.connections.isEmpty() && !current().link.value.linked && engine.state.value.account == null && !prefs.getBoolean("school-linked", false)

    fun startDemo(): Boolean {
        if (!demoActive() && !canStartDemo()) return false
        prefs.edit().putBoolean(DEMO_PREF, true).apply()
        showDemo()
        NextLessonWidget.update(context)
        return true
    }

    /** Rebuilds the demo for today, so the current and coming weeks always have lessons. */
    fun showDemo() {
        val now = java.time.ZonedDateTime.now(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE)
        snapshot.value = ch.fasrv.fanotes.schulnetz.demoSnapshot(now.toLocalDate(), now)
        link.value = SchulnetzLinkState(linked = true, baseUrl = baseUrl(), displayName = ch.fasrv.fanotes.schulnetz.DEMO_DISPLAY_NAME,
            lastPollAt = snapshot.value.fetchedAt, settings = notifySettings())
    }

    fun stopDemo() {
        if (!demoActive()) return
        prefs.edit().putBoolean(DEMO_PREF, false).apply()
        val shown = current()
        shown.loadCache()
        snapshot.value = shown.snapshot.value.takeUnless { it.isDemo() } ?: SchulnetzSnapshot()
        link.value = SchulnetzLinkState(baseUrl = baseUrl())
        NextLessonWidget.update(context)
    }

    fun deviceId(): String {
        val saved = prefs.getString("schulnetz-device", null)
        if (!saved.isNullOrBlank()) return saved
        val created = schulnetzDeviceId()
        prefs.edit().putString("schulnetz-device", created).apply()
        return created
    }

    fun themeId(): String = prefs.getString("theme", "system").orEmpty().ifBlank { "system" }

    fun setTheme(id: String) {
        prefs.edit().putString("theme", id).apply()
    }

    fun hasInstantPush(): Boolean = fcmPushHealthy(lastPushAt(), System.currentTimeMillis(), firebaseConfigured(context))

    fun notePreviousExit() {
        if (android.os.Build.VERSION.SDK_INT < 30) return
        val manager = context.getSystemService(android.app.ActivityManager::class.java) ?: return
        val info = runCatching { manager.getHistoricalProcessExitReasons(context.packageName, 0, 1) }.getOrNull()?.firstOrNull() ?: return
        val token = exitReasonToken(info.reason)
        if (!exitUnclean(token) || prefs.getLong(EXIT_SEEN, 0L) == info.timestamp) return
        prefs.edit().putLong(EXIT_SEEN, info.timestamp).apply()
        schulnetzLog.info("previous run did not shut down cleanly reason=$token ${trail.snapshot()}")
        val trace = runCatching {
            info.traceInputStream?.use { stream ->
                val buffer = ByteArray(12_000)
                val count = stream.read(buffer)
                if (count <= 0) "" else String(buffer, 0, count, Charsets.UTF_8)
            }.orEmpty()
        }.getOrDefault("")
        val excerpt = redactLogcatExcerpt(trace)
        if (excerpt.isNotBlank()) schulnetzLog.info("exit trace $excerpt")
        scope.launch {
            val live = redactLogcatExcerpt(readOwnLogcat())
            if (live.isNotBlank()) schulnetzLog.info("logcat $live")
        }
    }

    fun noteFolderExists(folder: String): Boolean = folderExists(store.tree(), folder)

    fun notes(folder: String = ""): List<VaultNode> {
        val skip = MANAGED_NOTE_PATHS
        return folderChildren(store.tree(), folder).filter { node ->
            node.kind == NoteKind.FOLDER || node.path !in skip
        }
    }

    fun writtenNoteCount(): Int = censusNotes(store.tree(), MANAGED_NOTE_PATHS).notes

    fun logNoteCensus() {
        val census = censusNotes(store.tree(), MANAGED_NOTE_PATHS)
        schulnetzLog.info("notes fetched=${census.notes} folders=${census.folders}")
    }

    fun homework(): HomeworkDocument {
        val text = managedText(HOMEWORK_NOTE_PATH) ?: return HomeworkDocument(emptyList())
        return (loadHomeworkMarkdown(text) as? NoteMarkdownLoad.Ready)?.document
            ?: throw IllegalStateException("${t(R.string.task_file_unreadable)}")
    }

    fun setHomeworkDone(id: String, done: Boolean) {
        patchHomework(id) { it.copy(done = done) }
    }

    fun setHomeworkNotes(id: String, notes: String) {
        patchHomework(id) { it.copy(notes = notes.take(4000)) }
    }

    private fun patchHomework(id: String, edit: (HomeworkTask) -> HomeworkTask): Unit = editingPlanner(HOMEWORK_NOTE_PATH) {
        val existing = managedText(HOMEWORK_NOTE_PATH)
        val loaded = existing?.let(::loadHomeworkMarkdown)
        if (loaded is NoteMarkdownLoad.Unreadable) error("${t(R.string.task_file_unreadable)}")
        val document = (loaded as? NoteMarkdownLoad.Ready)?.document ?: HomeworkDocument(emptyList())
        val now = ch.fasrv.fanotes.desk.homeworkStamp(document, id)
        val tasks = document.tasks.map { task ->
            if (task.id == id) edit(task).copy(updatedAt = now) else task
        }
        writeManaged(HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown(document.copy(tasks = tasks)))
        engine.notifyLocalChange()
    }

    fun importHomework(title: String, subject: String, due: String, notes: String): Unit = editingPlanner(HOMEWORK_NOTE_PATH) {
        val existing = managedText(HOMEWORK_NOTE_PATH)
        if (existing != null && loadHomeworkMarkdown(existing) is NoteMarkdownLoad.Unreadable) error("${t(R.string.task_file_unreadable)}")
        val document = existing?.let(::parseHomeworkMarkdown) ?: HomeworkDocument(emptyList())
        val dueDate = parseDisplayDate(due)?.toString()
        val now = isoNow()
        val next = appendSchoolAssignment(
            document,
            title,
            subject,
            dueDate,
            notes,
            "schulnetz-${java.util.UUID.randomUUID()}",
            now,
        ) ?: return@editingPlanner
        writeManaged(HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown(next))
        engine.notifyLocalChange()
    }

    fun calendar(): CalendarDocument {
        val text = managedText(CALENDAR_NOTE_PATH) ?: return emptyCalendar()
        return (loadCalendarMarkdown(text) as? NoteMarkdownLoad.Ready)?.document
            ?: throw IllegalStateException("${t(R.string.calendar_file_unreadable)}")
    }

    fun importExam(event: AgendaEvent): Unit = editingPlanner(CALENDAR_NOTE_PATH) {
        val existing = managedText(CALENDAR_NOTE_PATH)
        if (existing != null && loadCalendarMarkdown(existing) is NoteMarkdownLoad.Unreadable) error("${t(R.string.calendar_file_unreadable)}")
        val document = existing?.let(::parseCalendarMarkdown) ?: emptyCalendar()
        val id = "schulnetz-${event.id}"
        if (document.events.any { it.id == id }) return@editingPlanner
        val calendars = if (document.calendars.any { it.id == "school" }) document.calendars else document.calendars + CalendarDef("school", "Schule", "#3d8bfd")
        val added = CalendarEvent(
            id = id,
            calendarId = "school",
            title = event.label,
            start = event.start,
            end = event.end.ifBlank { event.start },
            allDay = !event.start.contains('T'),
            location = ch.fasrv.fanotes.schulnetz.cleanSchulnetzText(event.room),
            notes = event.comment,
        )
        writeManaged(CALENDAR_NOTE_PATH, serializeCalendarMarkdown(document.copy(calendars = calendars, events = document.events + added)))
        engine.notifyLocalChange()
    }

    /**
     * Saves the task dialog. [opened] is the task as the dialog showed it when it was opened: only the fields changed
     * since then are written, onto the task as it is in the file now. Null for a new task. With [addAgain] a task that
     * another device deleted is added again, as the dialog has it.
     */
    fun saveHomeworkTask(task: HomeworkTask, opened: HomeworkTask? = null, addAgain: Boolean = false): Unit = editingPlanner(HOMEWORK_NOTE_PATH) {
        val current = homework()
        val there = current.tasks.firstOrNull { it.id == task.id }
        if (opened != null && there == null && !addAgain) throw PlannerEntryGone(t(R.string.task_deleted_elsewhere))
        val edited = if (opened == null || there == null) task else there.withChanges(opened, task).also { if (it == there) return@editingPlanner }
        // After the task's last change and its deletion mark: an add-back wins over the delete on every device.
        val now = ch.fasrv.fanotes.desk.homeworkStamp(current, task.id)
        val next = edited.copy(updatedAt = now, createdAt = edited.createdAt.ifBlank { now })
        val tasks = if (there != null) current.tasks.map { if (it.id == task.id) next else it } else current.tasks + next
        writeManaged(HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown(current.copy(tasks = tasks)))
        engine.notifyLocalChange()
    }
    fun deleteHomeworkTask(id: String): Unit = editingPlanner(HOMEWORK_NOTE_PATH) {
        val current = homework()
        // With a tombstone, as on the desktop: a merge with another device's list does not bring the task back.
        val next = ch.fasrv.fanotes.desk.deleteHomeworkTask(current, id) ?: return@editingPlanner
        writeManaged(HOMEWORK_NOTE_PATH, serializeHomeworkMarkdown(next))
        engine.notifyLocalChange()
    }
    /**
     * Saves the event dialog, with [opened] and [addAgain] as in [saveHomeworkTask]. An `hw:` event is a due task shown in the calendar
     * (MANAGED_NOTES_MERGE.md). While the task is there, a change to it is a change of the task. Once the task is gone,
     * the event stays as an ordinary one under [ownId]: under its old id the next save of the task list would remove it.
     */
    fun saveCalendarEvent(event: CalendarEvent, opened: CalendarEvent? = null, ownId: String = java.util.UUID.randomUUID().toString(), addAgain: Boolean = false) {
        val ofTask = isHomeworkEventId(event.id)
        // Read outside the calendar's lock: saveHomeworkTask takes the task list's own.
        val task = if (ofTask) homework().tasks.firstOrNull { homeworkEventId(it.id) == event.id } else null
        if (task != null) return saveHomeworkTask(task.changedIn(event), opened?.let { task.changedIn(it) }, addAgain)
        editingPlanner(CALENDAR_NOTE_PATH) {
            val current = calendar()
            // Saved once already under its own id: that entry, not a second one.
            val there = current.events.firstOrNull { it.id == event.id } ?: current.events.firstOrNull { ofTask && it.id == ownId }
            if (opened != null && there == null && !addAgain) throw PlannerEntryGone(t(R.string.event_deleted_elsewhere))
            var next = if (opened == null || there == null) event else there.withChanges(opened, event).also { if (it == there && !ofTask) return@editingPlanner }
            // The check mark of a done task goes with the task.
            if (ofTask) next = next.copy(id = ownId, title = next.title.removePrefix("✓ "))
            // An event of a calendar that is gone would be dropped on the next read.
            if (current.calendars.none { it.id == next.calendarId }) next = next.copy(calendarId = defaultCalendarId(current, lastEventCalendar()))
            val events = if (there != null) current.events.map { if (it.id == there.id) next else it } else current.events + next
            writeManaged(CALENDAR_NOTE_PATH, serializeCalendarMarkdown(current.copy(events = events)))
            // Only a new event says where the next one should go.
            if (opened == null) prefs.edit().putString(LAST_EVENT_CALENDAR_PREF, next.calendarId).apply()
            engine.notifyLocalChange()
        }
    }

    /** The calendar the last new event was saved in; a setting of this device, never synced. */
    fun lastEventCalendar(): String? = prefs.getString(LAST_EVENT_CALENDAR_PREF, null)
    fun deleteCalendarEvent(id: String) {
        // Deleting a due task's event deletes the task, with its mark (MANAGED_NOTES_MERGE.md); the event goes with it.
        if (isHomeworkEventId(id)) homework().tasks.firstOrNull { homeworkEventId(it.id) == id }?.let { deleteHomeworkTask(it.id) }
        editingPlanner(CALENDAR_NOTE_PATH) {
            val current = calendar()
            writeManaged(CALENDAR_NOTE_PATH, serializeCalendarMarkdown(current.copy(events = current.events.filterNot { it.id == id })))
            engine.notifyLocalChange()
        }
    }

    fun deskPrefs(): DeskPrefs {
        val text = vault.read(DESK_PATH)?.decodeToString() ?: return DeskPrefs(theme = themeId())
        return parseDeskPrefs(text).let { if (it.theme.isBlank()) it.copy(theme = themeId()) else it }
    }

    fun saveDeskPrefs(prefs: DeskPrefs) {
        vault.write(DESK_PATH, serializeDeskPrefs(prefs).encodeToByteArray())
        setTheme(prefs.theme)
        engine.notifyLocalChange()
        NextLessonWidget.update(context)
    }

    fun lastPushAt(): Long = prefs.getLong(LAST_PUSH_PREF, 0L)

    /** True between the activity's onStart and onStop. Read by [boot] so it does not pause sync on screen. */
    var inForeground: Boolean
        get() = foreground.value
        set(value) { foreground.value = value }

    /** Start the saved FaNotes session before any push registration or fetch. */
    suspend fun boot() {
        try {
            // A process started for a push, a widget or a job loads the account but does not sync the notes.
            engine.start(syncNow = inForeground)
        } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            schulnetzLog.error(error)
        } finally {
            // Only a backgrounded app keeps automatic sync paused. On a cold start the activity's
            // onStart can run before boot finishes; pausing then would leave sync off while the app is open.
            // The app may also have come to the front while the engine was starting paused.
            if (!inForeground) engine.pauseAutomaticSync() else engine.resumeAutomaticSyncIfPaused()
            if (!booted.isCompleted) booted.complete(Unit)
        }
        configurePushDelivery(context)
        armTamRefresh(context, connections.value.connections.any { it.provider == SchoolProvider.TAM })
        watchNotesSyncJob()
        watchDocIndexJobs()
        watchCommuteOwner()
    }

    private var docIndexWatch: kotlinx.coroutines.Job? = null

    /** Document index jobs follow the FaNotes sign-in: periodic catch-up and the first build (see [DocIndexWork]). */
    private fun watchDocIndexJobs() {
        if (docIndexWatch != null) return
        docIndexWatch = scope.launch {
            var seenSignedIn = false
            engine.state.map { it.account != null }.distinctUntilChanged().collect { signedIn ->
                runCatching { docSearch.onAccount(signedIn, seenSignedIn) }
                if (signedIn) seenSignedIn = true
            }
        }
    }

    private var notesSyncWatch: kotlinx.coroutines.Job? = null

    /** The periodic notes sync runs while a FaNotes account is signed in (see [NotesSyncWork]). */
    private fun watchNotesSyncJob() {
        if (notesSyncWatch != null) return
        notesSyncWatch = scope.launch {
            var seenSignedIn = false
            engine.state.map { it.account != null }.distinctUntilChanged().collect { signedIn ->
                when (NotesSyncWork.action(signedIn, seenSignedIn)) {
                    NotesSyncWork.Action.SCHEDULE -> runCatching { NotesSyncWork.schedule(context) }
                    NotesSyncWork.Action.CANCEL -> runCatching { NotesSyncWork.cancel(context) }
                    NotesSyncWork.Action.NONE -> Unit
                }
                if (signedIn) seenSignedIn = true
            }
        }
    }

    suspend fun awaitBoot() {
        booted.await()
    }

    fun fcmToken(): String? = prefs.getString("fcm-token", null)?.trim()?.takeIf { it.isNotEmpty() }

    suspend fun registerFcmToken(token: String) {
        val trimmed = token.trim()
        if (trimmed.isBlank()) return
        prefs.edit().putString("fcm-token", trimmed).apply()
        awaitBoot()
        // Every server-linked connection has its own server identity, so each needs this device's token.
        pushLock.withLock { for (session in sessions().filter { it.connection.provider == SchoolProvider.SCHULNETZ }) session.uploadFcmToken(trimmed) }
    }

    /** The icon the launcher really shows: a saved choice whose switch never happened is corrected here. */
    fun iconChoice(): String {
        val saved = prefs.getString("launcher-icon", "standard").orEmpty().ifBlank { "standard" }
        return LauncherIcons.shown(context, saved).also { if (it != saved) setIconChoice(it) }
    }

    fun setIconChoice(id: String) {
        prefs.edit().putString("launcher-icon", id).apply()
    }

    fun recordOpenToday() {
        val today = java.time.LocalDate.now().toString()
        val kept = prefs.getStringSet("open-days", emptySet()).orEmpty().filter { it >= java.time.LocalDate.now().minusDays(40).toString() }.toMutableSet()
        kept += today
        prefs.edit().putStringSet("open-days", kept).apply()
    }

    fun streakDays(): Int = ch.fasrv.fanotes.schulnetz.openingStreak(prefs.getStringSet("open-days", emptySet()).orEmpty(), java.time.LocalDate.now())

    fun shareMeta(): String {
        val info = runCatching { context.packageManager.getPackageInfo(context.packageName, 0) }.getOrNull()
        val version = info?.versionName ?: "?"
        val code = info?.longVersionCode?.toString() ?: "?"
        return buildString {
            appendLine("app=$version ($code)")
            appendLine("package=${context.packageName}")
            appendLine("device=${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}")
            appendLine("android=${android.os.Build.VERSION.RELEASE} sdk=${android.os.Build.VERSION.SDK_INT}")
            appendLine("family=${SchulnetzBrowser.localAddressFamily()}")
        }
    }

    fun buildShareZip(includeCaptures: Boolean = false): File {
        val dir = File(context.cacheDir, "share").apply { mkdirs() }
        val zip = File(dir, "schulnetz-logs.zip")
        ZipOutputStream(zip.outputStream()).use { out ->
            fun put(name: String, text: String) {
                if (!diagnosticEntryAllowed(name, includeCaptures)) return
                out.putNextEntry(ZipEntry(name))
                out.write(text.toByteArray())
                out.closeEntry()
            }
            put("device.txt", shareMeta())
            put("schulnetz.log", schulnetzLog.text().ifBlank { "(leer)\n" })
            if (includeCaptures) {
                schulnetzLog.captureFiles().forEach { file -> put("captures/${file.name}", file.readText()) }
                val debug = redactSchulnetzSecrets(debugHtml())
                if (debug.isNotBlank()) put("last-page.html", debug)
            }
        }
        return zip
    }

    /** The sync's view of the vault: [baseVault], the files on disk (internal for the tests). */
    internal fun host() = object : SyncHost {
        override suspend fun vaultId(): String = vaultId
        override suspend fun scan(): List<SyncScanEntry> = baseVault.walkFiles().map { SyncScanEntry(it.path, it.size, it.mtimeMs) }
        // One file's size and time for the per-file status; the default would list the whole vault for every question.
        override suspend fun stat(path: String): SyncScanEntry? =
            baseVault.size(path).takeIf { it >= 0 }?.let { SyncScanEntry(path, it, baseVault.mtime(path)) }
        override suspend fun read(path: String): ByteArray = baseVault.read(path) ?: throw NoSuchElementException(path)
        override suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry {
            // A school file takes turns with the app's own edits of the lists.
            if (path.startsWith(SCHOOL_VAULT_DIR)) withContext(Dispatchers.IO) { synchronized(schoolFilesLock) { baseVault.write(path, bytes) } }
            else baseVault.write(path, bytes)
            return SyncScanEntry(path, bytes.size.toLong(), baseVault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
        }
        // A large download goes from its checked plain file to a temp file beside the target and is moved over it.
        override suspend fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long): SyncScanEntry {
            baseVault.writeDownloaded(path, open, size, sha256)
            return SyncScanEntry(path, baseVault.size(path).takeIf { it >= 0 } ?: size, baseVault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
        }
        // For the task and calendar notes the check and the write are one step with the app's own edits: a merge made
        // from an older version is refused (the engine tries again) instead of replacing what was just saved.
        override suspend fun writeIfUnchanged(path: String, bytes: ByteArray, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? = ifUnchanged(path, expectedSha256) {
            baseVault.write(path, bytes)
            SyncScanEntry(path, bytes.size.toLong(), baseVault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
        }
        override suspend fun writeKeeping(path: String, bytes: ByteArray, mtimeMs: Long, here: ByteArray): SyncScanEntry? = ifUnchanged(path, ch.fasrv.fanotes.sync.sha256Hex(here)) {
            ch.fasrv.fanotes.vault.keepVersionOrRefuse(baseVault, path, here, bytes)
            baseVault.write(path, bytes)
            SyncScanEntry(path, bytes.size.toLong(), baseVault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
        }
        override suspend fun writeVerifiedIfUnchanged(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? =
            ifUnchanged(path, expectedSha256) {
                baseVault.writeDownloaded(path, open, size, sha256)
                SyncScanEntry(path, baseVault.size(path).takeIf { it >= 0 } ?: size, baseVault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
            }
        override suspend fun removeIfUnchanged(path: String, expectedSha256: String): Boolean = ifUnchanged(path, expectedSha256) { baseVault.delete(path) } != null
        override suspend fun trashIfUnchanged(path: String, expectedSha256: String): Boolean = ifUnchanged(path, expectedSha256) { trashNow(path) } != null

        /**
         * The last look and the change in one step: under the planner lock for the task and calendar notes, under the
         * note's lock for every `.fanote`, always in this order (as [writeManaged]). Never waited for on the sync's only
         * thread: an edit that holds a lock may ask the sync something.
         */
        private suspend fun <T : Any> ifUnchanged(path: String, expectedSha256: String?, change: () -> T): T? = kotlinx.coroutines.withContext(Dispatchers.IO) {
            fun act() = ch.fasrv.fanotes.vault.ifFileUnchanged(baseVault, fanoteWorkspace, path, expectedSha256, change)
            when {
                path in MANAGED_NOTE_PATHS -> synchronized(plannerLock) { act() }
                path.startsWith(SCHOOL_VAULT_DIR) -> synchronized(schoolFilesLock) { act() }
                else -> act()
            }
        }
        // The real files, never the overlay (which serves an open note's working copy for some paths).
        override suspend fun remove(path: String) { baseVault.delete(path) }
        override val streams: Boolean get() = true
        override fun openStream(path: String): java.io.InputStream? = baseVault.openInput(path)
        override fun openSource(path: String): ch.fasrv.fanotes.fanote.FanoteSource? = baseVault.openSource(path)
        override suspend fun trash(path: String) = trashNow(path)
        private fun trashNow(path: String) {
            // A merged conflict copy goes to the trash, where it can be restored.
            ch.fasrv.fanotes.vault.trashVaultFile(baseVault, path, "sync-${java.util.UUID.randomUUID()}", ch.fasrv.fanotes.famd.isoNow())
        }
        override suspend fun readState(vaultId: String): String? = File(stateDir, fingerprint(vaultId) + ".json").takeIf { it.isFile }?.readText()
        override suspend fun writeState(vaultId: String, json: String?) {
            val file = File(stateDir, fingerprint(vaultId) + ".json")
            if (json == null) file.delete() else ch.fasrv.fanotes.vault.writeFileAtomically(file, json.encodeToByteArray())
        }
        override suspend fun keepBeforeMerge(path: String, bytes: ByteArray, merged: ByteArray, lasting: Boolean): Boolean =
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { ch.fasrv.fanotes.vault.keepVersionBeforeMerge(baseVault, path, bytes, merged, lasting) }

        override suspend fun readMergeBase(slot: String): String? = File(stateDir, fingerprint("merge-base:$slot") + ".json").takeIf { it.isFile }?.readText()
        override suspend fun writeMergeBase(slot: String, json: String?) {
            val file = File(stateDir, fingerprint("merge-base:$slot") + ".json")
            if (json == null) file.delete() else ch.fasrv.fanotes.vault.writeFileAtomically(file, json.encodeToByteArray())
        }
        override suspend fun readSecrets(): String? = secrets.read()
        override suspend fun writeSecrets(json: String?) { secrets.write(json) }
    }

    data class LocalToken(
        val baseUrl: String,
        val deviceId: String,
        val refreshToken: String,
        val accessToken: String,
        val accessExpiresAt: Long,
    )

    companion object {
        const val AKSA = "https://www.schulnetz-ag.ch/aksa"
        const val LOCAL_TOKEN_PATH = ".fanotes/schulnetz/link.json"
        const val LEASE_PATH = ".fanotes/schulnetz/lease.json"
        const val HYPOTHETICAL_PATH = ".fanotes/schulnetz/hypothetical.json"
        const val GRADE_BOOK_PATH = ".fanotes/schulnetz/grade-book.json"
        const val COLORS_PATH = ".fanotes/schulnetz/colors.json"
        const val DESK_PATH = ".fanotes/schulnetz/desk.json"
        /** How often due `.fanote` packs are looked for, and for how long after the app was left (a pack waits at most a minute after the last edit). */
        internal const val UPKEEP_STEP_MS = 5_000L
        internal const val UPKEEP_AFTER_LEAVING_MS = 120_000L
        const val HIDDEN_PATH = ".fanotes/schulnetz/hidden-lessons.json"
        const val PLANNED_PATH = ".fanotes/schulnetz/planned-absences.json"
        const val SNAPSHOT_VAULT_PATH = ".fanotes/schulnetz/snapshot.json"
        /** How long "Put away" waits for its copy to reach the account. */
        private const val COPY_UPLOAD_WAIT_MS = 90_000L
        /** When a TAM read last asked the account which school it names (see [SchoolSession.noteListsSeen]). */
        private const val LISTS_ASKED_AT_PREF = "lists-asked-at"
        private const val LISTS_ASK_EVERY_MS = 3 * 60 * 60_000L
        private val SLOT_LIST_PATHS = listOf(HYPOTHETICAL_PATH, GRADE_BOOK_PATH, HIDDEN_PATH, PLANNED_PATH)
        const val GUESS_GRADES_PREF = NotifyPrefs.GUESS
        const val COMMUTE_ACCOUNT_PREF = "commute-account"
        const val UNREVEALED_PREF = "unrevealed-grades"
        const val CHANGE_HISTORY_PREF = "change-history"
        const val PLANNER_HOLD_PREF = "hold-planner-upload"
        const val DIAGNOSTIC_MODE_PREF = "diagnostic-mode"
        const val DEMO_PREF = "demo-mode"
        const val LAST_EVENT_CALENDAR_PREF = "last-event-calendar"
        const val DIAGNOSTIC_SCENARIO_PREF = "diagnostic-scenario"
        val PLANNER_HOLD_PATHS = setOf(CALENDAR_NOTE_PATH, ch.fasrv.fanotes.vault.fanoteTwinOf(CALENDAR_NOTE_PATH), DESK_PATH)
        /** The task and calendar notes, under their legacy and their `.fanote` names: never listed as notes. */
        val MANAGED_NOTE_PATHS = setOf(HOMEWORK_NOTE_PATH, CALENDAR_NOTE_PATH, ch.fasrv.fanotes.vault.fanoteTwinOf(HOMEWORK_NOTE_PATH), ch.fasrv.fanotes.vault.fanoteTwinOf(CALENDAR_NOTE_PATH))
        const val FANOTE_FORMAT_PREF = "fanote-format"
        /** When the `.fanote` flag was last switched on (ms). */
        const val FANOTE_FORMAT_SINCE_PREF = "fanote-format-since"
        const val PLANNER_HOLD_OWNER = "planner-hold"
        const val SERVER_POLL_MS = 60_000L
        const val SILENT_AT = "schulnetz-silent-at"
        const val SEEN_CHANGES_PREF = "seen-changes"
        const val LAST_SYNC_OK_PREF = "last-sync-ok"
        const val PUSH_KEY_PREF = "push-key"
        const val SERVER_FETCHED_PREF = "server-fetched-at"
        const val OWN_READ_PREF = "last-own-read"
        const val TAM_ICS_PREF = "tam-ics-url"
        const val TAM_PERSON_PREF = "tam-person-id"
        /** The cached set-up page and read stamps of a TAM connection (TamSetup JSON). */
        const val TAM_SETUP_PREF = "tam-setup"
        /** When the last good TAM read ended (ms). */
        const val TAM_LAST_OK_PREF = "tam-last-ok-at"
        /** When the last good full TAM read ended (ms). */
        const val TAM_LAST_FULL_PREF = "tam-last-full-at"
        /** A good TAM read this recent makes a read on opening the app unnecessary. */
        const val TAM_FRESH_MS = 2 * 60_000L
        /** How the visible sign-in went: "azure", "oidc" or "form", and the hosts an "oidc" sign-in passed. */
        const val TAM_LOGIN_METHOD_PREF = "tam-login-method"
        const val TAM_LOGIN_HOSTS_PREF = "tam-login-hosts"
        /** Saved-password sign-ins in a row that got no clear answer (see TAM_PASSWORD_UNCLEAR_MAX). */
        const val TAM_PASSWORD_UNCLEAR_PREF = "tam-password-unclear"
        /** The silent sign-in history (see SilentSignIn.kt): failures, answered failures, first answered failure, prompts in a row. */
        const val SILENT_FAILURES = "schulnetz-silent-failures"
        const val SILENT_ANSWERED = "schulnetz-silent-answered"
        const val SILENT_FIRST_ANSWERED_AT = "schulnetz-silent-first-answered-at"
        const val SILENT_PROMPTS = "schulnetz-silent-prompts"
        /** When the phone last handed its Microsoft cookies to the server (PUT /link). */
        const val RELINK_AT = "schulnetz-relink-at"
        /** The server's own sign-in state from its last status answer (or POST /refresh), and its error token. */
        const val SERVER_NEEDS_REAUTH_PREF = "server-needs-reauth"
        const val SERVER_LAST_ERROR_PREF = "server-last-error"
        /** Pages schulNetz refused (loginto mode 1/6) and when: left out of the phone's own reads for a while (forbiddenPagesKept). */
        const val FORBIDDEN_PAGES_PREF = "schulnetz-forbidden-pages"
        /** Refusals in a row of the start and grades pages (pageRefused). */
        const val PAGE_REFUSALS_PREF = "schulnetz-page-refusals"
        /** Agenda types a read switched on and has not seen off again (AgendaPendingStore). */
        const val AGENDA_PENDING_PREF = "schulnetz-agenda-pending"
        private const val EXIT_SEEN = "schulnetz-exit-seen"

        private fun exitReasonToken(reason: Int): String = when (reason) {
            android.app.ApplicationExitInfo.REASON_ANR -> "anr"
            android.app.ApplicationExitInfo.REASON_CRASH -> "crash"
            android.app.ApplicationExitInfo.REASON_CRASH_NATIVE -> "crash-native"
            android.app.ApplicationExitInfo.REASON_LOW_MEMORY -> "low-memory"
            android.app.ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "excessive-resource"
            android.app.ApplicationExitInfo.REASON_SIGNALED -> "signaled"
            android.app.ApplicationExitInfo.REASON_EXIT_SELF -> "exit-self"
            android.app.ApplicationExitInfo.REASON_USER_REQUESTED -> "user-requested"
            android.app.ApplicationExitInfo.REASON_USER_STOPPED -> "user-stopped"
            else -> "other"
        }

        private fun readOwnLogcat(): String = runCatching {
            val process = ProcessBuilder("logcat", "-d", "-t", "60", "AndroidRuntime:E", "ActivityManager:E", "*:S")
                .redirectErrorStream(true)
                .start()
            val text = process.inputStream.bufferedReader().use { it.readText() }
            process.waitFor(1, java.util.concurrent.TimeUnit.SECONDS)
            process.destroy()
            text
        }.getOrDefault("")
        fun snapshotFile(context: Context, slot: String = PRIMARY_SLOT) = slotFile(context, slot, "schulnetz-snapshot.json")
        const val CONNECTIONS_PREF = "school-connections"
        /** Marker in the "web-session" preference: the session itself is in ConnectionSecrets. */
        const val SEALED = "sealed"
        /** The shown connection's slot, for the widget and notifications outside the graph. */
        const val ACTIVE_SLOT_PREF = "school-active-slot"
        const val PLACEHOLDER_ID = "primary0"
        /** Keys of one connection (namespaced in further slots), removed when its storage is wiped. */
        val SLOT_KEYS = listOf(
            "web-session", "schulnetz-base", "school-linked", "school-disconnected", "push-topic", "push-server",
            "change-cursor", "last-check", "last-check-error", SILENT_AT, SILENT_FAILURES, SILENT_ANSWERED, SILENT_FIRST_ANSWERED_AT, SILENT_PROMPTS, RELINK_AT, SERVER_NEEDS_REAUTH_PREF, SERVER_LAST_ERROR_PREF, SEEN_CHANGES_PREF, UNREVEALED_PREF, CHANGE_HISTORY_PREF,
            "fcm-sent-token", "fcm-sent-account", "fcm-sent-at", "tam-signed-in-at", TAM_ICS_PREF, TAM_PERSON_PREF, TAM_SETUP_PREF, TAM_LAST_OK_PREF, TAM_LAST_FULL_PREF, TAM_LOGIN_METHOD_PREF, TAM_LOGIN_HOSTS_PREF, TAM_PASSWORD_UNCLEAR_PREF,
            SETTINGS_DIRTY_PREF, SETTINGS_AT_PREF, SETTINGS_RESEND_PREF, LINK_PENDING_PREF, LINK_PENDING_TRIES_PREF, REVEALED_PENDING_PREF, REVEALS_SYNCED_PREF, TAM_DEVICE_LINK_PREF, TAM_DEVICE_LINK_AT_PREF,
            SIGNED_IN_AT_PREF, SIGNED_IN_UPTIME_PREF, CONNECTED_AGAIN_PREF,
            "fcm-sent-key", OWN_READ_PREF, SERVER_FETCHED_PREF, FORBIDDEN_PAGES_PREF, PAGE_REFUSALS_PREF, KEEPS_HISTORY_PREF,
        )
        /** Files under the share cache that hold the school's pages or logs (see [buildShareZip] and the diagnostics pages). */
        private val SHARED_SCHOOL_FILES = listOf("schulnetz-logs.zip", "schulnetz-seite.html", "kanti-diagnose.txt")
        /** Set after the first hidden-grade sync with the server. */
        const val REVEALS_SYNCED_PREF = "reveals-synced"
        /** The app changed its alert settings and the server has not confirmed them yet. */
        const val SETTINGS_DIRTY_PREF = "notify-settings-pending"
        /** A disconnect dropped the alert settings on the server: send them with the next link if the account has none. */
        const val SETTINGS_RESEND_PREF = "notify-settings-after-disconnect"
        /** The address of a school signed in to on this phone that the server has not confirmed yet. */
        const val LINK_PENDING_PREF = "school-link-pending"
        /** The PUT /link sent for [LINK_PENDING_PREF]. */
        const val LINK_PENDING_TRIES_PREF = "school-link-pending-tries"
        /** When the user last signed in here (or took the school along at a FaNotes sign-in or sign-out): [UserAction]. */
        const val SIGNED_IN_AT_PREF = "school-signed-in-at"
        const val SIGNED_IN_UPTIME_PREF = "school-signed-in-uptime"
        /** Disconnects the server has not confirmed ([WaitingDisconnect]). Not a SLOT_KEY: it outlives a removed connection. */
        const val DISCONNECT_WAITING_PREF = "school-disconnect-waiting"
        /** A disconnect sent late found the school connected again since, on another device. */
        const val CONNECTED_AGAIN_PREF = "school-connected-again"
        /** The server's settingsUpdatedAt the stored alert settings last matched. */
        const val SETTINGS_AT_PREF = "notify-settings-server-at"
        /** Grades revealed on this phone that the server ledger does not list as revealed yet. */
        const val REVEALED_PENDING_PREF = "revealed-pending"
        /** The server said it can keep this account's grade changes after a disconnect. */
        const val KEEPS_HISTORY_PREF = "grade-history-kept"
        /** A TAM connection shared with a browser: it has a device link and uploads its reads. */
        const val TAM_DEVICE_LINK_PREF = "tam-device-linked"
        const val TAM_DEVICE_LINK_AT_PREF = "tam-device-linked-at"
        /** A fresh share waits this long for the browser to claim it before an unread share ends. */
        const val TAM_SHARE_GRACE_MS = 60 * 60 * 1000L
    }

    /** What a disconnect sent to the server came to. */
    private enum class Sent { DROPPED, NOTHING, CONNECTED_AGAIN, WAITING }

    /**
     * One school connection: its session, sync state, caches, notification settings, widget data and
     * server identity. Everything it stores lives in its slot (see Connections.kt), so nothing leaks
     * into or overwrites another connection. Slot "" is the app's original storage.
     */
    inner class SchoolSession(initial: SchoolConnection) {
        @Volatile var connection: SchoolConnection = initial
        val slot: String = initial.slot
        val id: String get() = connection.id
        private val prefs = SlotPrefs(globalPrefs, initial.slot)
        private val agendaPending = AgendaPendingStore(prefs)
        val snapshot = MutableStateFlow(SchulnetzSnapshot())
        val link = MutableStateFlow(SchulnetzLinkState())
        val alerts: AlertScope get() = alertScopeOf(this)
        private val browser: SchulnetzBrowser get() = browserFor(slot)
        private fun sp(path: String) = slotVaultPath(slot, path)
        private val guestLock = Mutex()

        private val guestFile: File get() = slotFile(context, slot, "kanti-guest.json")
        /** This connection's credentials, sealed with the keystore. */
        internal val secrets = ConnectionSecrets(context, slot)

        @Volatile var signedOut: Boolean = false

        @Volatile var oauthPermitted: Boolean = false

        @Volatile var viewingSession: Boolean = false

        private var oauthConsumed = false

        private var loginResult: CompletableDeferred<Boolean>? = null

        private var lastRefreshAt = 0L

        /** The revision of the server snapshot this session last took (0 = none yet). */
        @Volatile private var pulledServerRevision = 0L

        private var lastSessionShownAt = 0L

        /** Schulnetz base, or the TAM school root (https://intranet.tam.ch/<school>). */
        fun baseUrl(): String = when (connection.provider) {
            SchoolProvider.TAM -> tamSchoolRoot(prefs.getString("schulnetz-base", null) ?: connection.baseUrl) ?: connection.baseUrl
            SchoolProvider.SCHULNETZ -> normalizeSchoolBase(prefs.getString("schulnetz-base", null) ?: connection.baseUrl.ifBlank { AKSA }) ?: AKSA
        }

        fun setBaseUrl(value: String) {
            val normal = when (connection.provider) {
                SchoolProvider.TAM -> tamSchoolRoot(value)
                SchoolProvider.SCHULNETZ -> normalizeSchoolBase(value)
            } ?: return
            if (normal != baseUrl()) {
                // A reveal id names no school: one made here and not sent yet must not count at the next school.
                prefs.edit().remove("web-session").remove(REVEALED_PENDING_PREF).remove(LINK_PENDING_PREF).apply()
                refusedOtherSchool = false
                signedOut = true
            }
            prefs.edit().putString("schulnetz-base", normal).apply()
            if (connections.value.byId(id) != null) saveRegistry(connections.value.withBaseUrl(id, normal))
        }

        /** The server identity this school is asked as right now; null while none has been made. Makes none. */
        fun knownAccountId(): String? =
            (if (slot == PRIMARY_SLOT) accountAuthOverride?.accountId ?: engine.state.value.account?.accountId else null) ?: readGuestFile()?.accountId

        /** The key pushes for this connection carry (see fanotes-site connectionRouteKey). */
        suspend fun routeKey(): String? {
            val account = (if (slot == PRIMARY_SLOT) engine.currentSession()?.accountId else null) ?: readGuestFile()?.accountId
            return account?.let(::connectionRouteKey)
        }

        /** True when this connection is linked and not disconnected. */
        fun schoolLinked(): Boolean = when (connection.provider) {
            SchoolProvider.TAM -> false
            SchoolProvider.SCHULNETZ -> prefs.getBoolean("school-linked", false) && !schoolDisconnected()
        }

        /** Reads this connection's cached snapshot after process start. */
        fun loadCache() {
            val cached = readCachedSnapshot()
            if (cached.fetchedAt.isNotBlank() || cached.grades.isNotEmpty() || cached.events.isNotEmpty()) snapshot.value = cached
            // A TAM connection has no server status; a past sign-in and a cache mean it is connected.
            val tamLinked = connection.provider == SchoolProvider.TAM && prefs.contains("tam-signed-in-at")
            // A Schulnetz connection the server confirmed before stays shown as connected after a restart; only the
            // server saying it has no link (or a disconnect) ends that, never a status call that was skipped or failed.
            link.value = link.value.copy(baseUrl = baseUrl(), linked = linkedOnStart(link.value.linked, tamLinked, schoolLinked()), displayName = if (tamLinked) connection.label else link.value.displayName)
        }

        /** A connection that is about to sign in for the first time starts from clean storage. */
        internal fun prepareNew(base: String) {
            if (slot != PRIMARY_SLOT) {
                wipeStorage(keepLists = true)
                // A place used before: an old sign-in or school copy the account still has must not come back with it.
                for (path in listOf(sp(LOCAL_TOKEN_PATH), sp(LEASE_PATH), sp(SNAPSHOT_VAULT_PATH))) dropCopy(path)
                // Wiped for a fresh start, not removed.
                synchronized(schoolFilesLock) { wipedSlots -= slot }
            }
            prefs.edit().putString("schulnetz-base", base).putBoolean("school-disconnected", false).apply()
            signedOut = true
        }

        /** Deletes everything this slot stores on the device. The original slot keeps app-wide files. */
        internal fun wipeStorage(keepLists: Boolean = false) {
            // A disconnect the server has not confirmed outlives the connection: the note, and the identity that sends it.
            val waiting = waitingDisconnects()
            val identity = if (waiting.any { it.account.isEmpty() }) readGuestFile() else null
            clearSchoolCache()
            deleteGuestFile()
            secrets.clear()
            if (slot != PRIMARY_SLOT) synchronized(schoolFilesLock) {
                wipedSlots += slot
                if (!keepLists) for (path in listOf(HYPOTHETICAL_PATH, GRADE_BOOK_PATH, COLORS_PATH, HIDDEN_PATH, PLANNED_PATH)) if (vault.exists(sp(path))) vault.delete(sp(path))
            }
            val editor = prefs.edit()
            if (slot == PRIMARY_SLOT) {
                for (key in SLOT_KEYS + NotifyPrefs.fields.map { it.second }) editor.remove(key)
            } else {
                for (key in prefs.keys()) globalPrefs.edit().remove(key).apply()
            }
            editor.commit()
            slotDir(context, slot)?.deleteRecursively()
            slotFile(context, slot, "schulnetz-debug.html").delete()
            SchoolCookies.forget(slot)
            identity?.let(::writeGuestFile)
            saveWaiting(waiting)
            if (slot != PRIMARY_SLOT) browsers.remove(slot)?.close()
            snapshot.value = SchulnetzSnapshot()
            link.value = SchulnetzLinkState(baseUrl = baseUrl())
        }

        /**
         * Removes this connection: its server identity and data, then the device copy. A server that cannot be reached
         * gets the removal later ([sendDisconnects]); only what that takes stays on the device.
         */
        internal suspend fun forgetEverything(history: UnlinkHistory, keepLists: Boolean = false) {
            disconnectOnServer(history, remove = true)
            CompanionAlerts.forgetAll(alerts, context)
            wipeStorage(keepLists)
            dropSignInFromAccount()
        }

        internal fun waitingDisconnects(): List<WaitingDisconnect> = parseWaitingDisconnects(prefs.getString(DISCONNECT_WAITING_PREF, null))

        /** On disk before anything else happens: a note that is lost leaves the server reading. */
        private fun saveWaiting(list: List<WaitingDisconnect>) {
            prefs.edit().run { if (list.isEmpty()) remove(DISCONNECT_WAITING_PREF) else putString(DISCONNECT_WAITING_PREF, waitingDisconnectsJson(list)) }.commit()
        }

        private fun userActionNow() = UserAction(
            System.currentTimeMillis(),
            android.os.SystemClock.elapsedRealtime(),
            android.provider.Settings.Global.getInt(context.contentResolver, android.provider.Settings.Global.BOOT_COUNT, 0),
            android.provider.Settings.Global.getInt(context.contentResolver, android.provider.Settings.Global.AUTO_TIME, 1) == 1,
        )

        /** The FaNotes account this connection belongs to, or blank. */
        private suspend fun ownAccount(): String = if (slot != PRIMARY_SLOT) "" else (accountAuthOverride?.accountId ?: engine.currentSession()?.accountId).orEmpty()

        private suspend fun accountAuth(): SchoolAuth? = if (slot != PRIMARY_SLOT) null else accountAuthOverride ?: engine.currentSession()?.let { SchoolAuth(it.accountId, it.token, false) }

        /**
         * The user's disconnect or removal. It is noted before it is sent, so a server that cannot be reached, or a
         * process that dies, does not lose it. True when the server dropped a link (and the alert settings with it).
         */
        internal suspend fun disconnectOnServer(history: UnlinkHistory, remove: Boolean): Boolean {
            if (demoActive()) return false
            val tam = connection.provider == SchoolProvider.TAM
            val shared = prefs.getBoolean(TAM_DEVICE_LINK_PREF, false)
            // A TAM connection has server data only when it was shared with a browser, or has an identity of its own to remove.
            if (tam && !shared && !(remove && readGuestFile() != null)) return false
            // A school still waiting on the phone's own identity goes to the account first, its history with it.
            if (ownAccount().isNotBlank() && readGuestFile() != null) runCatching { schoolAuth() }.onFailure { schulnetzLog.error(it) }
            val account = ownAccount()
            val guest = readGuestFile()
            val made = userActionNow()
            val hides = notifySettings().guessGrades
            fun note(who: String, id: String) = WaitingDisconnect(who, made, if (who.isEmpty()) UnlinkHistory.NONE else history, hides, tam, remove, ch.fasrv.fanotes.schulnetz.connectionRouteKey(id))
            val notes = listOfNotNull(account.takeIf { it.isNotBlank() }?.let { note(it, it) }, guest?.let { note("", it.accountId) })
            saveWaiting(waitingDisconnects().filter { old -> notes.none { it.account == old.account } } + notes)
            prefs.edit().remove(CONNECTED_AGAIN_PREF).apply()
            val dropped = withContext(Dispatchers.IO) { sendDisconnects(fresh = true) }
            if (!remove) scheduleDisconnectResend()
            return dropped
        }

        /**
         * Sends what the server has not confirmed. [fresh]: the user did it just now. Sent later, a disconnect says how
         * long ago it was made, and only to a server that then leaves newer connections alone. True when the server
         * dropped a link.
         */
        internal suspend fun sendDisconnects(fresh: Boolean): Boolean {
            var dropped = false
            for (waiting in waitingDisconnects()) {
                val auth = (if (waiting.account.isEmpty()) readGuestFile() else accountAuth()?.takeIf { it.accountId == waiting.account }) ?: continue
                val result = runCatching { sendDisconnect(auth, waiting, fresh) }.onFailure {
                    // An identity the server no longer knows has nothing left to disconnect.
                    if (auth.guest && (it as? SchulnetzHttpException)?.status == 401) return@onFailure
                    schulnetzLog.error(it)
                }
                val gone = auth.guest && (result.exceptionOrNull() as? SchulnetzHttpException)?.status == 401
                val sent = result.getOrNull()
                if (!gone && (sent == null || sent == Sent.WAITING)) continue
                if (sent == Sent.DROPPED) dropped = true
                if (sent == Sent.CONNECTED_AGAIN) prefs.edit().putBoolean(CONNECTED_AGAIN_PREF, true).apply()
                saveWaiting(waitingDisconnects().filter { it != waiting })
                // The server dropped the alert settings with the link, as at a disconnect it confirmed at once.
                if (sent == Sent.DROPPED && !fresh && schoolDisconnected()) prefs.edit().resendSettings().apply()
                // The server deleted this identity (or no longer knows it): it must not be used again.
                if (gone || (waiting.remove && auth.guest && sent != Sent.CONNECTED_AGAIN)) deleteGuestFile()
                if (waiting.tam && sent == Sent.DROPPED && !fresh) prefs.edit().remove(TAM_DEVICE_LINK_PREF).remove(TAM_DEVICE_LINK_AT_PREF).apply()
                // Nothing of a removed connection stays once its server side is gone.
                if (!fresh && waiting.remove && waitingDisconnects().isEmpty() && connections.value.bySlot(slot) == null && !pending.containsKey(slot)) slotDir(context, slot)?.deleteRecursively()
            }
            return dropped
        }

        /** True when a disconnect of this connection can be sent now: its FaNotes account is signed in, or its own identity is there. */
        suspend fun canSendDisconnect(): Boolean = waitingDisconnects().any { if (it.account.isEmpty()) readGuestFile() != null else accountAuth()?.accountId == it.account }

        private fun sendDisconnect(auth: SchoolAuth, waiting: WaitingDisconnect, fresh: Boolean): Sent {
            var sent = Sent.DROPPED
            if (fresh) {
                if (!unlinkOnServer(auth, waiting.history)) sent = Sent.NOTHING
            } else {
                val remote = client.status(auth)
                if (!remote.reachable) return Sent.WAITING
                if (!remote.lateDisconnect) {
                    // An older server would end whatever is linked now: wait until it can tell what came after.
                    if (remote.linked) return Sent.WAITING
                    sent = Sent.NOTHING
                } else {
                    // Marks hidden here stay hidden in what the account keeps. Only hiding is sent: it is safe for any school.
                    if (!auth.guest && waiting.hides && waiting.history == UnlinkHistory.KEEP && remote.linked) client.saveReveals(auth, unrevealedGradeIds(), emptySet())
                    val newer = client.unlink(auth, waiting.history, hideGrades = waiting.hides, age = disconnectAge(waiting.made, userActionNow()), deviceOnly = waiting.tam)
                    sent = if (newer) Sent.CONNECTED_AGAIN else if (remote.linked) Sent.DROPPED else Sent.NOTHING
                }
            }
            if (waiting.remove && auth.guest && sent != Sent.CONNECTED_AGAIN) client.deleteGuest(auth)
            return sent
        }

        /** The user signed in to this connection's school: that is newer than any disconnect still waiting for this identity. */
        private suspend fun userSignedIn() {
            val account = ownAccount()
            saveWaiting(waitingDisconnects().filter { it.account != account })
            val now = userActionNow()
            prefs.edit().putLong(SIGNED_IN_AT_PREF, now.at).putLong(SIGNED_IN_UPTIME_PREF, now.uptime).remove(CONNECTED_AGAIN_PREF).commit()
        }

        private fun signInAge(): Long = userActionAge(UserAction(prefs.getLong(SIGNED_IN_AT_PREF, 0L), prefs.getLong(SIGNED_IN_UPTIME_PREF, 0L)), userActionNow())

        /**
         * Disconnects this connection on the server, telling it first what this phone hides and has revealed. True when
         * the server dropped the link, and the alert settings with it; a failed request throws.
         */
        internal fun unlinkOnServer(auth: SchoolAuth, history: UnlinkHistory): Boolean {
            // A TAM connection only ever ends its own share: another device may have linked a Schulnetz school to the account since.
            if (connection.provider == SchoolProvider.TAM && !serverHasShare(auth)) return false
            val hides = notifySettings().guessGrades
            if (!auth.guest && hides && history == UnlinkHistory.KEEP) {
                val revealed = prefs.getStringSet(REVEALED_PENDING_PREF, emptySet()).orEmpty().toSet()
                runCatching { client.saveReveals(auth, unrevealedGradeIds(), revealed) }.onFailure { schulnetzLog.error(it) }
            }
            client.unlink(auth, history, hideGrades = hides)
            return true
        }

        /** True when the server keeps this connection's changed and deleted grades in the FaNotes account if asked. */
        private fun keepsGradeHistory(): Boolean = slot == PRIMARY_SLOT && connection.provider == SchoolProvider.SCHULNETZ &&
            prefs.getBoolean(KEEPS_HISTORY_PREF, false)

        /**
         * See [CompanionGraph.unlinkChoice]. TAM history stays on the phone, so TAM never adds any. The account's own
         * Schulnetz connection adds its grades only when the dialog showed the note; without it, what earlier schools
         * left still stays, as the kept grades page promises. Further connections are guests and keep nothing.
         */
        internal fun unlinkChoice(signedIn: Boolean): UnlinkHistory = when {
            connection.provider == SchoolProvider.TAM -> UnlinkHistory.EARLIER
            slot != PRIMARY_SLOT -> UnlinkHistory.NONE
            signedIn && keepsGradeHistory() -> UnlinkHistory.KEEP
            else -> UnlinkHistory.EARLIER
        }

        // Only an account keeps grades. Without one there is nothing to ask for, and no guest may be made for it.
        suspend fun keptGrades(): List<ch.fasrv.fanotes.schulnetz.GradeTrack> = withContext(Dispatchers.IO) {
            if (demoActive() || engine.currentSession() == null) emptyList() else client.keptGrades(schoolAuth())
        }

        suspend fun deleteGradeHistory() = withContext(Dispatchers.IO) {
            awaitBoot()
            gate.exclusive("grade-history") {
                if (demoActive() || engine.currentSession() == null) return@exclusive
                client.deleteGradeHistory(schoolAuth())
                // The phone's saved copy goes too, or the next read would keep showing it. A TAM history is the phone's own.
                if (connection.provider == SchoolProvider.SCHULNETZ && snapshot.value.gradeHistory.isNotEmpty()) {
                    snapshot.value = snapshot.value.copy(gradeHistory = emptyList())
                    writeCache(snapshot.value)
                }
            }
        }

        fun notifySettings(): NotifySettings = notifySettingsFromPrefs(
            present = { prefs.contains(it) },
            read = { prefs.getBoolean(it, false) },
        )

        fun setNotifySettings(settings: NotifySettings) {
            writeNotifySettings(settings)
            // Pending until the server confirms; a browser change never overwrites it meanwhile.
            prefs.edit().putBoolean(SETTINGS_DIRTY_PREF, true).commit()
            scope.launch { pushNotifySettings(null, settings) }
        }

        private fun writeNotifySettings(settings: NotifySettings) {
            val editor = prefs.edit()
            val values = settings.storedFields()
            for ((field, key) in NotifyPrefs.fields) {
                editor.putBoolean(key, values[field] == true)
            }
            editor.commit()
        }

        /** True when this connection's data is on the server: a Schulnetz link, or TAM shared with a browser. */
        fun serverShared(): Boolean = when (connection.provider) {
            SchoolProvider.SCHULNETZ -> link.value.linked
            SchoolProvider.TAM -> prefs.getBoolean(TAM_DEVICE_LINK_PREF, false)
        }

        /** Sends the alert settings; on success they match the server's stamp and are no longer pending. */
        private suspend fun pushNotifySettings(known: SchoolAuth?, settings: NotifySettings): Boolean {
            if (demoActive() || !serverShared()) return false
            val auth = known ?: runCatching { schoolAuth() }.getOrNull() ?: return false
            val stamp = runCatching { client.saveSettings(auth, settings) }.getOrElse { return false }
            // A newer change made meanwhile stays pending and is sent on its own.
            if (notifySettings() == settings) prefs.edit().putBoolean(SETTINGS_DIRTY_PREF, false).remove(SETTINGS_RESEND_PREF).putString(SETTINGS_AT_PREF, stamp).apply()
            return true
        }

        /**
         * After a status read: the browser and the app share the alert settings and the hidden grades
         * through the server. The app's own pending change is sent; a newer browser change is taken over.
         * After a disconnect the app's settings go up only when the account has none.
         */
        private suspend fun syncShared(auth: SchoolAuth, remote: SchulnetzLinkState) {
            if (demoActive() || !remote.linked) return
            val action = settingsSyncAction(
                dirty = prefs.getBoolean(SETTINGS_DIRTY_PREF, false),
                localStamp = prefs.getString(SETTINGS_AT_PREF, "").orEmpty(),
                serverStamp = remote.settingsUpdatedAt,
            )
            val resend = action == SettingsSync.NONE && prefs.getBoolean(SETTINGS_RESEND_PREF, false) && remote.settingsUpdatedAt.isBlank()
            when (if (resend) SettingsSync.PUSH else action) {
                SettingsSync.PUSH -> pushNotifySettings(auth, notifySettings())
                SettingsSync.ADOPT -> {
                    writeNotifySettings(remote.settings)
                    prefs.edit().remove(SETTINGS_RESEND_PREF).putString(SETTINGS_AT_PREF, remote.settingsUpdatedAt).apply()
                    schulnetzLog.info("alert settings taken over from the server slot=${slot.ifBlank { "primary" }}")
                    sharedChanged()
                }
                SettingsSync.NONE -> Unit
            }
            // Revealed ids name no school: they are only exchanged with a server linked to this phone's.
            if (notifySettings().guessGrades && !onOtherSchool(remote)) syncReveals(auth)
        }

        /** Hidden grades: what the browser revealed is revealed here, what this phone hides the server learns. */
        private fun syncReveals(auth: SchoolAuth) {
            val server = runCatching { client.reveals(auth) }.onFailure { schulnetzLog.error(it) }.getOrNull() ?: return
            val pending = prefs.getStringSet(REVEALED_PENDING_PREF, emptySet()).orEmpty().toSet()
            val first = !prefs.getBoolean(REVEALS_SYNCED_PREF, false)
            val known = if (first) snapshot.value.grades.map { gradeTargetId(it) }.filter { it.isNotBlank() }.toSet() else emptySet()
            val merge = mergeReveals(unrevealedGradeIds(), pending, server, firstSync = first, known = known)
            if (merge.local != unrevealedGradeIds()) {
                prefs.edit().putStringSet(UNREVEALED_PREF, merge.local).apply()
                sharedChanged()
            }
            val pushed = !merge.needsPush || runCatching { client.saveReveals(auth, merge.pushHidden, merge.pushRevealed) }.onFailure { schulnetzLog.error(it) }.isSuccess
            val confirmed = server.revealed + (if (pushed) merge.pushRevealed else emptySet())
            val left = pending - confirmed
            val editor = prefs.edit()
            if (left != pending) editor.putStringSet(REVEALED_PENDING_PREF, left)
            if (first && pushed) editor.putBoolean(REVEALS_SYNCED_PREF, true)
            editor.apply()
        }

        /** Tells the server about a grade revealed on this phone (best effort; retried on the next read). */
        private fun shareReveal(id: String) {
            if (demoActive() || !serverShared()) return
            val pending = prefs.getStringSet(REVEALED_PENDING_PREF, emptySet()).orEmpty().toMutableSet()
            if (pending.add(id)) prefs.edit().putStringSet(REVEALED_PENDING_PREF, pending.toList().takeLast(MAX_LEDGER_IDS).toSet()).apply()
            scope.launch {
                val auth = runCatching { schoolAuth() }.getOrNull() ?: return@launch
                val sent = runCatching { client.saveReveals(auth, emptyList(), listOf(id)) }.isSuccess
                if (sent) {
                    val now = prefs.getStringSet(REVEALED_PENDING_PREF, emptySet()).orEmpty().toMutableSet()
                    if (now.remove(id)) prefs.edit().putStringSet(REVEALED_PENDING_PREF, now).apply()
                }
            }
        }

        /** Every browser that can read this connection (Kanti+ im Browser). */
        suspend fun webBrowsers(): List<WebBrowserSession> = withContext(Dispatchers.IO) {
            if (demoActive() || !serverShared()) return@withContext emptyList()
            val auth = schoolAuth()
            client.webSessions(auth)
        }

        suspend fun revokeWebBrowser(id: String) = withContext(Dispatchers.IO) {
            val auth = schoolAuth()
            client.revokeWebSession(auth, id)
            // A TAM connection no browser reads any more leaves the server at once.
            if (connection.provider == SchoolProvider.TAM && prefs.getBoolean(TAM_DEVICE_LINK_PREF, false)) {
                val left = runCatching { client.webSessions(auth) }.getOrNull()
                if (left != null && left.isEmpty()) {
                    if (serverHasShare(auth)) endTamShare(auth)
                }
            }
        }

        /**
         * Adds this connection to a browser pairing. A TAM connection first gets a device link and its
         * current read, so the browser has something to show; nothing TAM-related was on the server before.
         */
        internal suspend fun joinWebPairing(code: String, finish: Boolean) = withContext(Dispatchers.IO) {
            val auth = schoolAuth()
            if (connection.provider == SchoolProvider.TAM) {
                val linked = client.linkDevice(auth, baseUrl(), deviceId(), connection.label, notifySettings().guessGrades)
                prefs.edit().putBoolean(TAM_DEVICE_LINK_PREF, true).putLong(TAM_DEVICE_LINK_AT_PREF, System.currentTimeMillis()).commit()
                if (prefs.getBoolean(SETTINGS_RESEND_PREF, false)) syncShared(auth, linked) else pushNotifySettings(auth, notifySettings())
                val current = snapshot.value
                if (current.fetchedAt.isNotBlank() && !current.isDemo()) uploadShared(auth, current, SchulnetzLinkState(linked = true, baseUrl = baseUrl()))
            }
            client.webPair(auth, code, connection.id, connection.label, connection.provider, finish, unrevealedGradeIds())
        }

        /** True when the server's link is a device link, the kind a TAM share has. */
        private fun serverHasShare(auth: SchoolAuth): Boolean =
            runCatching { client.status(auth) }.onFailure { schulnetzLog.error(it) }.getOrNull()?.let { it.linked && it.mode == "device" } == true

        /**
         * Notes what the lists hold as this school's. With a FaNotes account only once the account's link, asked after
         * the lists were read, does not name another school: what another phone added there after switching stays out.
         * The user may be waiting: asked with a short timeout, and nothing is moved to the account from here.
         */
        internal suspend fun noteListsSeen() {
            if (slot != PRIMARY_SLOT) return
            try {
                val seen = seenNow() ?: return
                if (seen.account.isNotEmpty() && seen.entries.isNotEmpty()) {
                    if (linkUnsettled()) return
                    val auth = accountAuth() ?: return
                    val remote = withContext(Dispatchers.IO) { client.status(auth, quick = true) }
                    if (linkUnsettled()) return
                    if (onOtherSchool(remote)) return listsMemory.noteElsewhere()
                }
                noteSeen(seen)
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                // Not confirmed: what was noted before stands.
                schulnetzLog.error(error)
            }
        }

        /** After a TAM read, which needs no server: with an account the server is asked at most every few hours. */
        private suspend fun noteListsSeenAfterRead() {
            if (slot != PRIMARY_SLOT) return
            if (listsAccount()?.isEmpty() != true) {
                val now = System.currentTimeMillis()
                if (now - prefs.getLong(LISTS_ASKED_AT_PREF, 0L) in 0 until LISTS_ASK_EVERY_MS) return
                prefs.edit().putLong(LISTS_ASKED_AT_PREF, now).apply()
            }
            noteListsSeen()
        }

        /**
         * The account's link does not yet say what this phone did: its sign-in or a disconnect has not arrived, or its
         * school has not moved to the account. Another school named now is no sign that another phone switched.
         */
        private fun linkUnsettled(): Boolean =
            signInPending() || waitingDisconnects().isNotEmpty() || connection.provider == SchoolProvider.SCHULNETZ && readGuestFile() != null

        /** The account's school on the server is not this phone's: another phone switched it. */
        private fun onOtherSchool(remote: SchulnetzLinkState): Boolean = remote.reachable && remote.linked && !sameSchool(remote.baseUrl, baseUrl())

        /** A read of the server's copy was refused as another school's, and no status was read since. */
        @Volatile private var refusedOtherSchool = false

        /** The user signed in to this phone's school here and the server has not confirmed it: the phone may bring it there. */
        private fun signInPending(): Boolean = prefs.getString(LINK_PENDING_PREF, null)?.let { sameSchool(it, baseUrl()) } == true

        private fun noteSignInPending() {
            val now = userActionNow()
            prefs.edit().putString(LINK_PENDING_PREF, baseUrl()).putInt(LINK_PENDING_TRIES_PREF, 0).putLong(SIGNED_IN_AT_PREF, now.at).putLong(SIGNED_IN_UPTIME_PREF, now.uptime).commit()
        }

        private fun clearSignInPending() = prefs.edit().remove(LINK_PENDING_PREF).remove(LINK_PENDING_TRIES_PREF).apply()

        /** A status was read: it says itself where the server is, and linked to this school it confirms the sign-in. */
        internal fun noteServerSchool(remote: SchulnetzLinkState) {
            if (!remote.reachable) return
            refusedOtherSchool = false
            if (remote.linked && sameSchool(remote.baseUrl, baseUrl())) clearSignInPending()
        }

        /** The server's copy of the school is not, or not yet known to be, this phone's school. */
        private fun serverElsewhere(): Boolean = signInPending() || refusedOtherSchool || onOtherSchool(link.value)

        /**
         * After the phone's own read worked: uploads it, and gives the server the phone's cookies when that is due. The
         * phone reads fine: a server that lost its own sign-in gets them, and so does every server after the phone
         * signed in again by itself. A sign-in the server has not confirmed is sent again, also to another school.
         */
        internal fun shareOwnRead(auth: SchoolAuth, read: SchulnetzSnapshot, remote: SchulnetzLinkState, statusOk: Boolean) {
            val shared = uploadShared(auth, read, remote)
            val lastRelinkAt = prefs.getLong(RELINK_AT, 0L)
            val now = System.currentTimeMillis()
            if (signInPending()) {
                if (statusOk && pendingRelinkDue(prefs.getInt(LINK_PENDING_TRIES_PREF, 0), lastRelinkAt, now)) relinkServer(auth, "sign-in-not-confirmed")
                return
            }
            val serverSignedOut = remote.linked && remote.needsReauth
            if (shared && serverRelinkDue(ownReadOk = true, freshSignIn = freshSignIn, serverNeedsReauth = serverSignedOut, lastRelinkAt = lastRelinkAt, now = now)) {
                relinkServer(auth, if (freshSignIn) "silent-sign-in" else "server-signed-out")
            }
        }

        /** The server dropped the alert settings with the link (see [SETTINGS_RESEND_PREF]). */
        private fun SlotPrefs.Editor.resendSettings() =
            putBoolean(SETTINGS_RESEND_PREF, true).putBoolean(SETTINGS_DIRTY_PREF, false).remove(SETTINGS_AT_PREF)

        /** PUT /link with the phone's Microsoft cookies, as the visible sign-in sends it. */
        private fun sendSignIn(auth: SchoolAuth): Result<SchulnetzLinkState> {
            prefs.edit().putLong(RELINK_AT, System.currentTimeMillis()).putInt(LINK_PENDING_TRIES_PREF, prefs.getInt(LINK_PENDING_TRIES_PREF, 0) + 1).apply()
            return runCatching { client.linkWeb(auth, baseUrl(), deviceId(), ch.fasrv.fanotes.schulnetz.SCHULNETZ_USER_AGENT, exportSsoCookies(slot), "Kanti+", notifySettings().guessGrades, signInAge()) }
                .onSuccess {
                    refusedOtherSchool = false
                    clearSignInPending()
                }
                // The user disconnected the school, or chose another one, after this sign-in: it is not sent again.
                .onFailure { if ((it as? SchulnetzHttpException)?.status == 410) clearSignInPending() }
        }

        /**
         * The server refused a sign-in sent by itself as older than what the user did since. Where that was a
         * disconnect, this phone follows: it stops reading and offers the sign-in again. A server that holds another
         * school instead is handled as any other school.
         */
        private fun followLaterDisconnect(auth: SchoolAuth) {
            val remote = runCatching { client.status(auth) }.onFailure { schulnetzLog.error(it) }.getOrNull() ?: return
            if (!remote.reachable || remote.linked) return
            disconnectSchool(serverDropped = true)
            schulnetzLog.info("disconnected reason=disconnected-since-sign-in")
        }

        /**
         * Uploads a read of this phone's school. False when the account is linked to another one: the phone then neither
         * writes into it nor switches it back (no relink, no sign-in prompt).
         */
        internal fun uploadShared(auth: SchoolAuth, read: SchulnetzSnapshot, remote: SchulnetzLinkState): Boolean {
            var other = onOtherSchool(remote)
            if (!other) {
                runCatching { client.uploadSnapshot(auth, read, baseUrl()) }.onFailure {
                    if ((it as? SchulnetzHttpException)?.status == 409) other = true else schulnetzLog.error(it)
                }
            }
            if (other) schulnetzLog.info("snapshot upload skipped reason=other-school")
            return !other
        }

        /**
         * Removes the server copy of a TAM share, a device link. It runs by itself, so no dialog speaks for it: it adds
         * no history, and what the account kept of a Schulnetz school before stays.
         */
        private fun endTamShare(auth: SchoolAuth): Boolean =
            runCatching { client.unlink(auth, UnlinkHistory.EARLIER) }.onFailure { schulnetzLog.error(it) }.onSuccess {
                prefs.edit().remove(TAM_DEVICE_LINK_PREF).remove(TAM_DEVICE_LINK_AT_PREF).resendSettings().apply()
            }.isSuccess

        /**
         * After a TAM read: a connection shared with a browser uploads what it read. When no browser
         * reads it any more, the server copy is removed and nothing is uploaded again.
         */
        private suspend fun shareTamRead() {
            if (!prefs.getBoolean(TAM_DEVICE_LINK_PREF, false) || demoActive()) return
            val auth = runCatching { schoolAuth() }.getOrNull() ?: return
            val remote = runCatching { client.status(auth) }.onFailure { schulnetzLog.error(it) }.getOrNull() ?: return
            if (!remote.reachable) return
            if (!remote.linked || remote.mode != "device") {
                // The server no longer keeps this connection for a browser.
                prefs.edit().remove(TAM_DEVICE_LINK_PREF).remove(TAM_DEVICE_LINK_AT_PREF).resendSettings().apply()
                return
            }
            val linkedAt = prefs.getLong(TAM_DEVICE_LINK_AT_PREF, 0L)
            if (remote.webSessions <= 0 && System.currentTimeMillis() - linkedAt > TAM_SHARE_GRACE_MS) {
                if (endTamShare(auth)) schulnetzLog.info("tam share ended reason=no-browser")
                return
            }
            uploadShared(auth, snapshot.value, remote)
            syncShared(auth, remote)
        }

        fun unrevealedGradeIds(): Set<String> = prefs.getStringSet(UNREVEALED_PREF, emptySet()).orEmpty().toSet()

        /** The last notices the change feed delivered here (newest first), as stored. Redaction happens when shown. */
        fun changeHistory(): List<SchulnetzChange> = parseChangeHistory(prefs.getString(CHANGE_HISTORY_PREF, null))

        private fun recordHistory(items: List<SchulnetzChange>, guessGrades: Boolean) {
            if (demoActive() || items.isEmpty()) return
            val now = java.time.Instant.now().toString()
            val next = recordChanges(changeHistory(), items, now, guessGrades, snapshot.value)
            prefs.edit().putString(CHANGE_HISTORY_PREF, serializeChangeHistory(next)).apply()
            historyTick.value = historyTick.value + 1
        }

        fun addUnrevealedGrades(ids: Collection<String>) {
            val next = ids.filter { it.isNotBlank() }
            if (next.isEmpty()) return
            val stored = prefs.getStringSet(UNREVEALED_PREF, emptySet()).orEmpty().toMutableSet()
            if (!stored.addAll(next)) return
            prefs.edit().putStringSet(UNREVEALED_PREF, stored).apply()
        }

        fun revealGrade(id: String) {
            if (id.isBlank()) return
            val stored = prefs.getStringSet(UNREVEALED_PREF, emptySet()).orEmpty().toMutableSet()
            if (!stored.remove(id)) return
            prefs.edit().putStringSet(UNREVEALED_PREF, stored).apply()
            shareReveal(id)
        }

        suspend fun refreshSchulnetz(caller: String = "unspecified") {
            if (demoActive()) { showDemo(); return }
            if (schoolDisconnected()) return
            trail.caller(caller)
            schulnetzLog.info("refresh queued caller=$caller ${trail.snapshot()} lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()}")
            withContext(Dispatchers.IO) {
                gate.exclusive("refresh:$caller") {
                    schulnetzLog.info("refresh running caller=$caller lockHeld=true holder=${gate.holder.orEmpty()}")
                    val cpuBefore = android.os.Process.getElapsedCpuTime()
                    val wallBefore = System.currentTimeMillis()
                    val result = refreshLocked(caller)
                    lastRefreshAt = System.currentTimeMillis()
                    // Processor time of the whole app process meanwhile (all threads, not the browser's own process).
                    schulnetzLog.info("refresh done caller=$caller ms=${lastRefreshAt - wallBefore} cpuMs=${android.os.Process.getElapsedCpuTime() - cpuBefore} ok=${result.dataOk} own=${result.ownReadOk}")
                    // The last check moves only when something was really read; the own-read time only for the phone's own read.
                    val editor = prefs.edit()
                    if (result.dataOk) editor.putLong("last-check", lastRefreshAt)
                    if (result.ownReadOk) editor.putLong(OWN_READ_PREF, lastRefreshAt)
                    if (!result.dataOk && prefs.getString("last-check-error", "").isNullOrBlank()) editor.putString("last-check-error", "Schulnetz nicht erreichbar")
                    editor.apply()
                }
            }
        }

        private suspend fun refreshLocked(caller: String): RefreshResult {
            awaitBoot()
            // A TAM connection reads on the device only; it has no server identity or push.
            if (connection.provider == SchoolProvider.TAM) { val ok = refreshTam(caller); noteListsSeenAfterRead(); return RefreshResult(ok, ok) }
            val session = runCatching { schoolAuth() }.getOrElse { error ->
                prefs.edit().putString("last-check-error", error.message ?: "Schulnetz nicht erreichbar").apply()
                schulnetzLog.error(error)
                return RefreshResult(false, false)
            }
            val previous = snapshot.value
            prefs.edit().putString("last-check-error", "").apply()
            var statusOk = false
            // Read before the status is asked: see [noteListsSeen].
            val seen = if (slot == PRIMARY_SLOT) seenNow() else null
            val remote = runCatching { client.status(session).also { statusOk = true } }.getOrElse { error ->
                if (error is SchulnetzHttpException && error.status == 404) {
                    SchulnetzLinkState(reachable = false, baseUrl = baseUrl(), lastError = error.message.orEmpty())
                } else if (error is SchulnetzHttpException && error.status == 503) {
                    // The server is down for a moment (a restart): the connection itself did not end.
                    link.value.copy(reachable = false, linked = linkedOnStart(link.value.linked, false, schoolLinked()), lastError = error.message.orEmpty())
                } else {
                    prefs.edit().putString("last-check-error", error.message ?: "Schulnetz nicht erreichbar").apply()
                    link.value.copy(lastError = error.message ?: "Schulnetz nicht erreichbar")
                }
            }
            if (statusOk) {
                prefs.edit().putBoolean(SERVER_NEEDS_REAUTH_PREF, remote.linked && remote.needsReauth && !onOtherSchool(remote)).putString(SERVER_LAST_ERROR_PREF, remote.lastError)
                    .putBoolean(KEEPS_HISTORY_PREF, remote.keepsGradeHistory).apply()
                noteServerSchool(remote)
            }
            if (seen != null) {
                if (seen.account.isEmpty()) noteSeen(seen)
                else if (statusOk && !linkUnsettled()) {
                    if (onOtherSchool(remote)) listsMemory.noteElsewhere() else noteSeen(seen)
                }
            }
            link.value = remote.copy(needsReauth = false)
            if (remote.linked) syncShared(session, remote)
            if (usesWebsiteSession(baseUrl())) {
                freshSignIn = false
                val scraped = refreshWebsite(previous)
                var serverDataOk = false
                if (scraped != null) {
                    link.value = link.value.copy(needsReauth = false, lastError = "")
                    publishSnapshot(previous, scraped, notifySettings())
                    shareOwnRead(session, scraped, remote, statusOk)
                } else if (remote.linked && !link.value.needsReauth && !onOtherSchool(remote)) {
                    if (statusOk && !serverSnapshotNeeded(remote.revision, pulledServerRevision)) {
                        schulnetzLog.info("snapshot skipped revision unchanged")
                        serverDataOk = true
                    } else {
                        val body = runCatching { client.snapshot(session, baseUrl()) }.getOrNull()
                        val server = body?.let { parseNormalizedSnapshot(it) }
                        if (server != null && server.revision > 0L) pulledServerRevision = server.revision
                        // The server copy can be partial; it never empties lessons or grades this app holds.
                        val next = server?.let { ch.fasrv.fanotes.schulnetz.adoptServerSnapshot(previous, it) }
                        if (next != null) { publishSnapshot(previous, next, notifySettings()); serverDataOk = true }
                    }
                }
                if (remote.linked) prefs.edit().putBoolean("school-linked", true).remove("push-topic").remove("push-server").apply()
                configurePushDelivery(context)
                NextLessonWidget.update(context)
                // A signed-out server's copy is old: taking it is not a check.
                return RefreshResult(dataOk = scraped != null || (serverDataOk && !(remote.linked && remote.needsReauth)), ownReadOk = scraped != null)
            }
            if (remote.linked) {
                deleteLocalToken()
                prefs.edit().putBoolean("school-linked", true).remove("push-topic").remove("push-server").apply()
                var next = previous
                // Another school's copy is not this phone's to take.
                val elsewhere = onOtherSchool(remote)
                if (elsewhere) {
                    schulnetzLog.info("snapshot skipped reason=other-school")
                } else if (statusOk && !serverSnapshotNeeded(remote.revision, pulledServerRevision)) {
                    schulnetzLog.info("snapshot skipped revision unchanged")
                } else {
                    val body = client.snapshot(session, baseUrl())
                    val server = parseNormalizedSnapshot(body)
                    if (server != null && server.revision > 0L) pulledServerRevision = server.revision
                    next = server?.let { ch.fasrv.fanotes.schulnetz.adoptServerSnapshot(previous, it) } ?: previous
                }
                publishSnapshot(previous, next, notifySettings())
                val changes = if (elsewhere) null else runCatching { client.changes(session, prefs.getLong("change-cursor", 0L), probeDeviceKey(fcmToken().orEmpty()), school = baseUrl()) }.getOrNull()
                if (changes != null) applyServerChanges(changes)
                configurePushDelivery(context)
                NextLessonWidget.update(context)
                return RefreshResult(dataOk = statusOk, ownReadOk = false)
            }
            val localOk = refreshLocally(previous)
            configurePushDelivery(context)
            NextLessonWidget.update(context)
            return RefreshResult(localOk, localOk)
        }

        fun hypothetical(): List<HypotheticalGrade> {
            val text = vault.read(sp(HYPOTHETICAL_PATH))?.decodeToString() ?: return emptyList()
            val obj = runCatching { parseJson(text) as? JsonValue.Obj }.getOrNull() ?: return emptyList()
            return obj.array("grades")?.items.orEmpty().mapNotNull { item ->
                val grade = item as? JsonValue.Obj ?: return@mapNotNull null
                val mark = grade.double("mark") ?: return@mapNotNull null
                HypotheticalGrade(
                    id = grade.string("id") ?: return@mapNotNull null,
                    courseId = grade.string("courseId").orEmpty(),
                    title = grade.string("title").orEmpty(),
                    mark = mark,
                    weight = grade.double("weight") ?: 1.0,
                )
            }
        }

        fun saveHypothetical(grades: List<HypotheticalGrade>) {
            val body = buildString {
                append("{\"version\":1,\"grades\":[")
                grades.forEachIndexed { index, grade ->
                    if (index > 0) append(',')
                    append("{\"id\":").append(escapeJson(grade.id))
                    append(",\"courseId\":").append(escapeJson(grade.courseId))
                    append(",\"title\":").append(escapeJson(grade.title))
                    append(",\"mark\":").append(grade.mark)
                    append(",\"weight\":").append(grade.weight)
                    append('}')
                }
                append("]}")
            }
            vault.write(sp(HYPOTHETICAL_PATH), body.encodeToByteArray())
            engine.notifyLocalChange()
        }

        fun gradeBook(): GradeBook {
            val text = vault.read(sp(GRADE_BOOK_PATH))?.decodeToString() ?: return GradeBook()
            return parseGradeBook(text)
        }

        fun saveGradeBook(book: GradeBook) {
            vault.write(sp(GRADE_BOOK_PATH), serializeGradeBook(book).encodeToByteArray())
            engine.notifyLocalChange()
        }

        fun subjectColors(): Map<String, String> {
            val text = vault.read(sp(COLORS_PATH))?.decodeToString() ?: return emptyMap()
            val obj = runCatching { parseJson(text) as? JsonValue.Obj }.getOrNull() ?: return emptyMap()
            return obj.fields.mapNotNull { (key, value) ->
                val color = (value as? JsonValue.Str)?.value ?: return@mapNotNull null
                key to color
            }.toMap()
        }

        fun hiddenLessons(): List<HiddenLesson> {
            val text = vault.read(sp(HIDDEN_PATH))?.decodeToString() ?: return emptyList()
            return parseHiddenLessons(text)
        }

        fun saveHiddenLessons(rules: List<HiddenLesson>) {
            vault.write(sp(HIDDEN_PATH), serializeHiddenLessons(rules).encodeToByteArray())
            engine.notifyLocalChange()
            NextLessonWidget.update(context)
        }

        fun plannedAbsences(): List<PlannedAbsence> {
            val text = vault.read(sp(PLANNED_PATH))?.decodeToString() ?: return emptyList()
            return parsePlannedAbsences(text)
        }

        /** Stored on the device and in the user's own vault sync only; never sent to Schulnetz. */
        fun savePlannedAbsences(items: List<PlannedAbsence>) {
            vault.write(sp(PLANNED_PATH), serializePlannedAbsences(items).encodeToByteArray())
            engine.notifyLocalChange()
        }

        fun lastCheckAt(): Long = prefs.getLong("last-check", 0L)

        fun lastCheckError(): String = prefs.getString("last-check-error", "").orEmpty()

        fun nextCheckAt(): Long {
            val last = lastCheckAt()
            if (last <= 0L) return 0L
            return last + schoolFallbackIntervalMs(context)
        }

        /**
         * One short read of new school changes. Used from FCM and the rare fallback.
         * Does not scrape Schulnetz and does not sync notes.
         */
        suspend fun pullChangeDelta(): Boolean {
            if (demoActive() || schoolDisconnected()) return true
            awaitBoot()
            var ok = false
            withContext(Dispatchers.IO) {
                withTimeoutOrNull(8_000) {
                    if (snapshot.value.fetchedAt.isBlank() && snapshot.value.grades.isEmpty() && snapshot.value.events.isEmpty()) {
                        val cached = readCachedSnapshot()
                        if (cached.fetchedAt.isNotBlank() || cached.grades.isNotEmpty() || cached.events.isNotEmpty()) snapshot.value = cached
                    }
                    val session = runCatching { schoolAuth() }.getOrNull()
                    // Believed to be on another school: ask again before taking or dropping anything, another phone may have switched back.
                    if (session != null && onOtherSchool(link.value)) {
                        runCatching { client.status(session) }.getOrNull()?.takeIf { it.reachable }?.let {
                            noteServerSchool(it)
                            link.value = it.copy(needsReauth = false)
                        }
                    }
                    if (session != null && onOtherSchool(link.value)) {
                        ok = true
                    } else if (session != null) {
                        var refused = false
                        val note = { error: Throwable -> if ((error as? SchulnetzHttpException)?.status == 409) refused = true }
                        val changes = runCatching { client.changes(session, prefs.getLong("change-cursor", 0L), probeDeviceKey(fcmToken().orEmpty()), quick = true, school = baseUrl()) }.onFailure(note).getOrNull()
                        if (changes != null) {
                            applyServerChanges(changes)
                            prefs.edit().putLong("last-check", System.currentTimeMillis()).putString("last-check-error", "").apply()
                        }
                        val body = runCatching { client.snapshot(session, baseUrl()) }.onFailure(note).getOrNull()
                        val server = body?.let { parseNormalizedSnapshot(it) }
                        // When the server last read Schulnetz: decides whether the app reads it itself (ownReadDue).
                        server?.fetchedAt?.let { parseSchulnetzInstant(it) }?.let { prefs.edit().putLong(SERVER_FETCHED_PREF, it.toEpochMilli()).apply() }
                        if (server != null && server.revision > 0L) pulledServerRevision = server.revision
                        // Week by week: an empty, partial or older server week keeps the stored lessons.
                        val next = server?.let { ch.fasrv.fanotes.schulnetz.adoptServerSnapshot(snapshot.value, it) }
                        if (next != null && next.fetchedAt.isNotBlank()) {
                            snapshot.value = next
                            writeCache(next)
                        }
                        if (refused || body != null) refusedOtherSchool = refused
                        if (refused) schulnetzLog.info("pull skipped reason=other-school")
                        // Nothing to take from another school's copy is not a failed pull.
                        ok = refused || (changes != null && body != null)
                    }
                    NextLessonWidget.update(context)
                }
            }
            return ok
        }

        /**
         * One connection on opening the app: the server's copy first when it has one, then the app's own
         * Schulnetz read when [ownReadDue] (or [ownRead]) asks for it. TAM connections read on the device.
         */
        suspend fun syncForeground(caller: String, ownRead: Boolean): Boolean {
            if (demoActive()) { showDemo(); return true }
            if (schoolDisconnected()) return true
            val serverLinked = schoolLinked()
            val pulled = if (serverLinked) pullChangeDelta() else true
            if (ownRead && serverReadFirst(serverLinked && !serverElsewhere(), prefs.getBoolean(SERVER_NEEDS_REAUTH_PREF, false), connection.provider == SchoolProvider.SCHULNETZ)) {
                // Pull-to-refresh: the server reads Schulnetz (seconds) instead of the phone's own slow read inside the spinner.
                val started = System.currentTimeMillis()
                val read = runCatching { withContext(Dispatchers.IO) { client.serverRead(schoolAuth()) } }.getOrElse { error ->
                    if (error is kotlinx.coroutines.CancellationException) throw error
                    schulnetzLog.error(error)
                    null
                }
                val took = System.currentTimeMillis() - started
                if (read == null) {
                    schulnetzLog.info("pull server-read unavailable ms=$took")
                } else if (read.needsReauth) {
                    prefs.edit().putBoolean(SERVER_NEEDS_REAUTH_PREF, true).putString(SERVER_LAST_ERROR_PREF, read.lastError).apply()
                    schulnetzLog.info("pull server-read needsReauth=true error=${read.lastError} ms=$took")
                } else if (read.ok) {
                    schulnetzLog.info("pull server-read ok=true read=${read.read} ms=$took")
                    prefs.edit().putBoolean(SERVER_NEEDS_REAUTH_PREF, false).putString(SERVER_LAST_ERROR_PREF, "").apply()
                    val fresh = pullChangeDelta()
                    // The phone's own read, when still due, continues after the spinner stopped.
                    val later = System.currentTimeMillis()
                    if (ownReadDue(serverLinked, prefs.getLong(SERVER_FETCHED_PREF, 0L), signedOut || prefs.getBoolean(SERVER_NEEDS_REAUTH_PREF, false), prefs.getLong(OWN_READ_PREF, 0L), later)) {
                        launchOwnRead("$caller-own")
                    }
                    return fresh
                } else {
                    schulnetzLog.info("pull server-read ok=false read=${read.read} ms=$took")
                }
            }
            val now = System.currentTimeMillis()
            // A phone that is waiting to sign in again silently keeps trying on every opening.
            val serverNeedsReauth = link.value.needsReauth || signedOut || prefs.getBoolean(SERVER_NEEDS_REAUTH_PREF, false)
            val fetchedAt = prefs.getLong(SERVER_FETCHED_PREF, 0L)
            val due = ownRead || ownReadDue(serverLinked, fetchedAt, serverNeedsReauth, prefs.getLong(OWN_READ_PREF, 0L), now)
            if (!due) return pulled
            if (!ownRead && !ownReadUrgent(serverLinked, fetchedAt, serverNeedsReauth, now)) {
                // Only the 30-minute own-read rule: do not keep the spinner waiting for it.
                schulnetzLog.info("open own-read deferred")
                launchOwnRead(caller)
                return pulled
            }
            return runCatching { refreshSchulnetz(caller); true }.getOrElse { error ->
                if (error is kotlinx.coroutines.CancellationException) throw error
                schulnetzLog.error(error)
                false
            } && pulled
        }

        /** Runs the phone's own read on the graph scope, so it goes on after the caller returned. */
        private fun launchOwnRead(caller: String) {
            scope.launch {
                try {
                    refreshSchulnetz(caller)
                } catch (error: kotlinx.coroutines.CancellationException) {
                    throw error
                } catch (error: Throwable) {
                    schulnetzLog.error(error)
                }
            }
        }

        internal suspend fun uploadFcmToken(token: String) {
            if (demoActive() || schoolDisconnected()) return
            val session = runCatching { schoolAuth() }.getOrNull() ?: return
            val now = System.currentTimeMillis()
            val sentToken = prefs.getString("fcm-sent-token", "").orEmpty()
            val sentAccount = prefs.getString("fcm-sent-account", "").orEmpty()
            val sentAt = prefs.getLong("fcm-sent-at", 0L)
            val key = pushKey()
            // An install that registered before push keys existed sends its key once.
            val keyMissing = prefs.getString("fcm-sent-key", "").orEmpty() != key
            if (!keyMissing && !fcmTokenNeedsUpload(token, session.accountId, sentToken, sentAccount, sentAt, now, false)) return
            val uploaded = runCatching { withContext(Dispatchers.IO) { client.registerFcmToken(session, token, key) } }.onFailure { schulnetzLog.error(it) }.isSuccess
            if (!uploaded) return
            prefs.edit()
                .putString("fcm-sent-token", token)
                .putString("fcm-sent-account", session.accountId)
                .putLong("fcm-sent-at", now)
                .putString("fcm-sent-key", key)
                .apply()
        }

        fun setSubjectColor(subject: String, color: String) {
            val keys = ch.fasrv.fanotes.schulnetz.colorKeys(subject)
            if (keys.isEmpty()) return
            val next = subjectColors().toMutableMap()
            if (color.isBlank()) keys.forEach { next.remove(it) } else keys.forEach { next[it] = color }
            val body = buildString {
                append('{')
                next.entries.forEachIndexed { index, (name, value) ->
                    if (index > 0) append(',')
                    append(escapeJson(name)).append(':').append(escapeJson(value))
                }
                append('}')
            }
            vault.write(sp(COLORS_PATH), body.encodeToByteArray())
            engine.notifyLocalChange()
        }

        /**
         * The school page session (ids and PHPSESSID) is sealed in [secrets]; the preference only says
         * that one exists, so every place that removes "web-session" still ends it.
         */
        fun saveWebSession(session: WebSession) {
            val json = """{"base":${escapeJson(session.baseUrl)},"php":${escapeJson(session.phpSessionId)},"id":${escapeJson(session.id)},"transid":${escapeJson(session.transid)}}"""
            if (secrets.put("web-session", json)) prefs.edit().putString("web-session", SEALED).apply()
            else prefs.edit().putString("web-session", json).apply()
        }

        fun debugHtml(): String = slotFile(context, slot, "schulnetz-debug.html").takeIf { it.isFile }?.readText().orEmpty()

        private fun rememberDebug(html: String) {
            if (html.isBlank()) return
            slotFile(context, slot, "schulnetz-debug.html").writeText(html.take(150_000))
        }

        private fun keepDebug(html: String) {
            rememberDebug(html)
            if (html.isNotBlank()) schulnetzLog.rememberPage("last", "", html)
        }

        private fun readWebSession(): WebSession? {
            val marker = prefs.getString("web-session", null) ?: return null
            val raw = if (marker == SEALED) secrets.get("web-session") ?: return null else marker
            // An older plain session moves into the sealed store.
            if (marker != SEALED && secrets.put("web-session", raw)) prefs.edit().putString("web-session", SEALED).apply()
            val obj = runCatching { parseJson(raw) as? JsonValue.Obj }.getOrNull() ?: return null
            val id = obj.string("id").orEmpty()
            val transid = obj.string("transid").orEmpty()
            if (id.isBlank() || transid.isBlank()) return null
            return WebSession(obj.string("base").orEmpty().ifBlank { baseUrl() }, obj.string("php").orEmpty(), id, transid)
        }

        private suspend fun refreshWebsite(previous: SchulnetzSnapshot): SchulnetzSnapshot? {
            schulnetzLog.info("refresh pages family=${SchulnetzBrowser.localAddressFamily()} signedOut=$signedOut lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()} microsoftCookies=${microsoftCookieNames(slot)}")
            var current = readWebSession() ?: WebSession(baseUrl(), phpSessionCookie(baseUrl(), slot), "", "")
            val context = trail.snapshot()
            val skipPages = forbiddenPagesNow()
            if ("1" in skipPages) {
                // Every sign-in opens the start page, and it was refused twice in a row: nothing is read until the pause ends.
                schulnetzLog.info("refresh skipped reason=start-page-refused lockHeld=true")
                return null
            }
            var bundle = runCatching { client.fetchWeb(baseUrl(), current, browser::load, signedOut, schulnetzLog::info, previous, context, skipPages = skipPages, toggler = browser::toggle, restoreAgenda = agendaPending.codes(), agendaPending = agendaPending::store, lightLoader = browser::loadLight) }.onFailure { schulnetzLog.error(it) }.getOrNull()
            storeCaptures(bundle)
            notePagesRead(bundle)
            if (bundle != null && bundle.problem == SessionProblem.FORBIDDEN) return afterForbidden(previous, bundle)
            if (bundle != null && bundle.oauthPage != null && bundle.okPages > 0) {
                val kept = recoverOauth(previous, bundle)
                signedInAgain()
                return kept
            }
            if (bundle == null || bundle.problem != SessionProblem.NONE) {
                // Also a Microsoft page (INTERACTIVE): the hidden browser tries once more on its own
                // before anyone is asked, and asks only when signInAlertDue says so.
                schulnetzLog.info("session problem=${bundle?.problem ?: "load-failed"} lockHeld=true holder=${gate.holder.orEmpty()}")
                keepDebug(bundle?.debugHtml.orEmpty())
                val attempt = silentLogin("session-problem")
                val silent = attempt.session
                if (silent == null) {
                    noteSilentFailure(attempt.outcome, "session-problem")
                    return null
                }
                current = silent
                bundle = runCatching { client.fetchWeb(baseUrl(), current, browser::load, signedOut = false, trace = schulnetzLog::info, previous = previous, context = trail.snapshot(), skipPages = skipPages, toggler = browser::toggle, restoreAgenda = agendaPending.codes(), agendaPending = agendaPending::store, lightLoader = browser::loadLight) }.onFailure { schulnetzLog.error(it) }.getOrNull()
                storeCaptures(bundle)
                notePagesRead(bundle)
                if (bundle != null && bundle.problem == SessionProblem.FORBIDDEN) return afterForbidden(previous, bundle)
                if (bundle != null && bundle.oauthPage != null && bundle.okPages > 0) {
                    signedInAgain()
                    return keepLoaded(previous, bundle.snapshot)
                }
                if (bundle == null || bundle.problem != SessionProblem.NONE) {
                    keepDebug(bundle?.debugHtml.orEmpty())
                    // Signed in, but the pages still did not read: an answered failure, never the backoff.
                    noteSilentFailure(if (bundle?.problem == SessionProblem.INTERACTIVE) SilentOutcome.INTERACTIVE else SilentOutcome.FAILED, "after-silent-sign-in")
                    return null
                }
            }
            if (bundle.session.id.isNotBlank()) saveWebSession(bundle.session.copy(phpSessionId = phpSessionCookie(baseUrl(), slot)))
            keepDebug(bundle.debugHtml)
            // Nothing loaded (offline, or the start page never finished): no new data, no sign-in verdict.
            if (bundle.okPages == 0) {
                schulnetzLog.info("refresh read nothing okPages=0 lockHeld=true")
                return null
            }
            if (bundle.problem != SessionProblem.LOGIN_WALL && bundle.problem != SessionProblem.INTERACTIVE) {
                signedInAgain()
                schulnetzLog.info("login required cleared okPages=${bundle.okPages} lockHeld=true")
            }
            return keepLoaded(previous, bundle.snapshot).copy(readErrors = bundle.snapshot.readErrors.filter { it != "Bei Schulnetz neu anmelden" })
        }

        /** Pages schulNetz refused (loginto mode 1/6) that are still left out: `pageid:epochMillis` pairs. */
        private fun forbiddenPagesKeptNow(): Map<String, Long> =
            ch.fasrv.fanotes.schulnetz.forbiddenPagesKept(prefs.getString(FORBIDDEN_PAGES_PREF, "").orEmpty(), System.currentTimeMillis())

        private fun forbiddenPagesNow(): Set<String> = forbiddenPagesKeptNow().keys

        /** A page that was read is not refused any more. */
        private fun notePagesRead(bundle: WebBundle?) {
            val stored = prefs.getString(PAGE_REFUSALS_PREF, "").orEmpty()
            if (bundle == null || stored.isEmpty()) return
            prefs.edit().putString(PAGE_REFUSALS_PREF, ch.fasrv.fanotes.schulnetz.pageRefusalsText(ch.fasrv.fanotes.schulnetz.pageRefusalsKept(stored, bundle.pagesRead))).apply()
        }

        /**
         * schulNetz refused [page] and logged it ("Ihre Aktion wurde aufgezeichnet"). It is left out of reads for a
         * day; the start and grades pages are tried again by the next read and pause for an hour only when that is
         * refused too (pageRefused).
         */
        private fun noteRefusal(page: String, detail: String) {
            val refused = ch.fasrv.fanotes.schulnetz.pageRefused(
                prefs.getString(FORBIDDEN_PAGES_PREF, "").orEmpty(), prefs.getString(PAGE_REFUSALS_PREF, "").orEmpty(), page, System.currentTimeMillis(),
            )
            prefs.edit()
                .putString(FORBIDDEN_PAGES_PREF, ch.fasrv.fanotes.schulnetz.forbiddenPagesText(refused.forbidden))
                .putString(PAGE_REFUSALS_PREF, ch.fasrv.fanotes.schulnetz.pageRefusalsText(refused.counts))
                .apply()
            schulnetzLog.info("schulnetz refused page=${page.ifBlank { "-" }} $detail skippedFor=${refused.pauseMs / 3_600_000}h lockHeld=true")
        }

        /**
         * A refused page also signs the session out. No silent sign-in and no second try now: the next refresh signs
         * in again (noteRefusal says what it leaves out). Nobody is asked to sign in.
         */
        private fun afterForbidden(previous: SchulnetzSnapshot, bundle: WebBundle): SchulnetzSnapshot? {
            noteRefusal(bundle.forbiddenPage.orEmpty(), "okPages=${bundle.okPages}")
            signedOut = true
            keepDebug(bundle.debugHtml)
            if (bundle.okPages == 0) return null
            return keepLoaded(previous, bundle.snapshot).copy(readErrors = bundle.snapshot.readErrors.filter { it != "Bei Schulnetz neu anmelden" })
        }

        private fun storeCaptures(bundle: WebBundle?) {
            bundle?.captures?.forEach { (name, html) -> schulnetzLog.rememberPage(name, "", html) }
        }

        private suspend fun recoverOauth(previous: SchulnetzSnapshot, bundle: WebBundle): SchulnetzSnapshot {
            schulnetzLog.info("oauth handshake page=${bundle.oauthPage} okPages=${bundle.okPages} lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()}")
            keepDebug(bundle.debugHtml)
            val partial = keepLoaded(previous, bundle.snapshot)
            delay(2_000)
            val attempt = silentLogin("oauth-retry")
            val fresh = attempt.session
            if (fresh == null) {
                // Part of the read worked: remember the attempt for the retry gap, but never ask the user here.
                if (attempt.outcome != SilentOutcome.BACKOFF) saveSilentState(afterSilentAttempt(silentState(), attempt.outcome, System.currentTimeMillis()))
                return partial
            }
            val pageId = bundle.oauthPage ?: return partial
            if (pageId == "1" || pageId == "scheduler" || pageId == "ical") return partial
            val html = debugHtml()
            val retryUrl = ch.fasrv.fanotes.schulnetz.linkedPageUrl(html, pageId, baseUrl(), fresh.id)
                ?: pageUrl(baseUrl(), pageId, fresh.id, fresh.transid)
            schulnetzLog.info("oauth retry page=$pageId lockHeld=true holder=${gate.holder.orEmpty()} url=${redactSchulnetzSecrets(retryUrl)}")
            val page = runCatching { browser.load(retryUrl) }.onFailure { schulnetzLog.error(it) }.getOrNull() ?: return partial
            val classified = classifySchulnetzPage(page.finalUrl, page.body)
            schulnetzLog.info("oauth retry result rule=${classified.rule} class=${classified.problem} bytes=${page.body.length} lockHeld=true")
            if (classified.problem != SessionProblem.NONE) return partial
            sessionIdsFromPage(page.finalUrl, page.body)?.let { ids ->
                saveWebSession(fresh.copy(id = ids.id, transid = ids.transid))
            }
            return keepLoaded(previous, client.mergePage(partial, pageId, page.body))
        }

        /** One silent sign-in: how it ended, and the new page session when it worked. */
        private inner class SilentAttempt(val outcome: SilentOutcome, val session: WebSession? = null)

        private fun silentState(): SilentSignInState = SilentSignInState(
            lastAttemptAt = prefs.getLong(SILENT_AT, 0L),
            failures = prefs.getInt(SILENT_FAILURES, 0),
            answeredFailures = prefs.getInt(SILENT_ANSWERED, 0),
            firstAnsweredFailureAt = prefs.getLong(SILENT_FIRST_ANSWERED_AT, 0L),
            interactiveInRow = prefs.getInt(SILENT_PROMPTS, 0),
        )

        private fun saveSilentState(state: SilentSignInState) {
            prefs.edit()
                .putLong(SILENT_AT, state.lastAttemptAt)
                .putInt(SILENT_FAILURES, state.failures)
                .putInt(SILENT_ANSWERED, state.answeredFailures)
                .putLong(SILENT_FIRST_ANSWERED_AT, state.firstAnsweredFailureAt)
                .putInt(SILENT_PROMPTS, state.interactiveInRow)
                .apply()
        }

        /** Set when this refresh signed in again silently; the server then gets the fresh cookies too. */
        @Volatile private var freshSignIn = false

        /**
         * Opens Schulnetz's start page in the hidden WebView: the same page, cookie jar and user agent
         * the visible sign-in uses. The browser waits until the Microsoft chain settles (see
         * SchulnetzBrowser.scheduleCapture), so a page Microsoft only passes through is never the result.
         */
        private suspend fun silentLogin(caller: String): SilentAttempt {
            val now = System.currentTimeMillis()
            val state = silentState()
            if (!silentAttemptAllowed(state, now)) {
                schulnetzLog.info("silent login suppressed caller=$caller lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()} reason=backoff failures=${state.failures}")
                return SilentAttempt(SilentOutcome.BACKOFF)
            }
            if (!hasMicrosoftCookies(slot)) {
                schulnetzLog.info("silent login skipped caller=$caller lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()} reason=no-microsoft-cookies")
                return SilentAttempt(SilentOutcome.NO_COOKIES)
            }
            // The attempt time first: a crash or a kill mid-chain still counts for the gap.
            prefs.edit().putLong(SILENT_AT, now).apply()
            schulnetzLog.info("silent login attempt caller=$caller lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()} failures=${state.failures} url=${webLoginUrl(baseUrl())}")
            val landed = runCatching { browser.load(webLoginUrl(baseUrl())) }.onFailure { schulnetzLog.error(it) }.getOrNull()
            val html = landed?.body.orEmpty()
            val url = landed?.finalUrl.orEmpty()
            if (landed == null || unloadedPage(html, landed.error)) {
                schulnetzLog.info("silent login unsettled caller=$caller error=${landed?.error ?: "exception"} final=${pageToken(url)}")
                return SilentAttempt(SilentOutcome.UNSETTLED)
            }
            val classified = classifySchulnetzPage(url, html)
            schulnetzLog.info("silent login finished caller=$caller rule=${classified.rule} lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()} final=${redactSchulnetzSecrets(url)}")
            keepDebug(html)
            if (classified.problem == SessionProblem.INTERACTIVE) return SilentAttempt(SilentOutcome.INTERACTIVE)
            if (classified.problem == SessionProblem.FORBIDDEN) {
                // The start page was refused: no verdict about the sign-in, so nobody is asked.
                noteRefusal("1", "caller=$caller")
                return SilentAttempt(SilentOutcome.UNSETTLED)
            }
            if (classified.problem == SessionProblem.OAUTH_FAILED || !isLoggedInLanding(url, html)) return SilentAttempt(SilentOutcome.FAILED)
            val ids = sessionIdsFromPage(url, html) ?: extractWebSession(url, html, baseUrl())?.let {
                ch.fasrv.fanotes.schulnetz.PageSessionIds(it.id, it.transid, "extract")
            } ?: return SilentAttempt(SilentOutcome.FAILED)
            val previousId = readWebSession()?.id.orEmpty()
            val fresh = WebSession(baseUrl(), phpSessionCookie(baseUrl(), slot), ids.id, ids.transid)
            saveWebSession(fresh)
            signedOut = false
            freshSignIn = true
            saveSilentState(afterSilentAttempt(state, SilentOutcome.SIGNED_IN, now))
            schulnetzLog.info("discarded previous session ${sessionChange(previousId, ids.id)} source=${ids.source} caller=$caller")
            return SilentAttempt(SilentOutcome.SIGNED_IN, fresh)
        }

        /**
         * A silent sign-in did not work. The next refresh tries again (signedOut makes it start with the
         * Microsoft chain); the user is asked only when [signInAlertDue] says so, never for the backoff.
         */
        private fun noteSilentFailure(outcome: SilentOutcome, caller: String) {
            val now = System.currentTimeMillis()
            val state = afterSilentAttempt(silentState(), outcome, now)
            if (outcome != SilentOutcome.BACKOFF) saveSilentState(state)
            signedOut = true
            val serverConfirmed = serverConfirmsSignOut(prefs.getBoolean(SERVER_NEEDS_REAUTH_PREF, false), prefs.getString(SERVER_LAST_ERROR_PREF, "").orEmpty())
            val alert = signInAlertDue(state, outcome, now, serverConfirmed)
            schulnetzLog.info("silent login failed caller=$caller outcome=${outcome.name.lowercase()} failures=${state.failures} answered=${state.answeredFailures} prompts=${state.interactiveInRow} serverConfirmed=$serverConfirmed alert=$alert")
            if (alert) markLoginRequired()
        }

        /** The phone reads Schulnetz again: the silent history starts over and a shown sign-in alert goes away. */
        private fun signedInAgain() {
            val hadTrouble = signedOut || link.value.needsReauth || prefs.getInt(SILENT_FAILURES, 0) > 0
            // A read that started signed out ran the Microsoft chain itself: its cookies are fresh too.
            if (signedOut) freshSignIn = true
            signedOut = false
            link.value = link.value.copy(needsReauth = false, lastError = "")
            if (!hadTrouble) return
            saveSilentState(afterSilentAttempt(silentState(), SilentOutcome.SIGNED_IN, prefs.getLong(SILENT_AT, 0L)))
            CompanionAlerts.forget(alerts, context, "schulnetz-login-required")
        }

        /**
         * Hands the phone's current Microsoft cookies to the server, exactly like the visible sign-in
         * does, so the server's own grade checks run again. Our server only; nothing is sent to Schulnetz.
         */
        private fun relinkServer(auth: SchoolAuth, reason: String) {
            // By itself away from another school only for a sign-in made here that the server has not confirmed:
            // otherwise two phones would switch it back and forth.
            if (connection.provider != SchoolProvider.SCHULNETZ || !hasMicrosoftCookies(slot) || (onOtherSchool(link.value) && !signInPending())) return
            sendSignIn(auth)
                .onSuccess { linked ->
                    link.value = linked.copy(needsReauth = false)
                    prefs.edit().putBoolean(SERVER_NEEDS_REAUTH_PREF, false).apply()
                    schulnetzLog.info("server sign-in renewed reason=$reason serverNeedsReauth=${linked.needsReauth}")
                }
                .onFailure {
                    schulnetzLog.error(it)
                    if ((it as? SchulnetzHttpException)?.status == 410) followLaterDisconnect(auth)
                }
        }

        /**
         * The server says its own sign-in ended (a "reauth" push). The phone first reads Schulnetz
         * itself, signing in silently when needed, and hands its cookies to the server; it asks the
         * user only when that fails the way [signInAlertDue] requires.
         */
        suspend fun healAfterServerSignOut(caller: String) {
            if (demoActive() || schoolDisconnected() || connection.provider != SchoolProvider.SCHULNETZ) return
            refreshSchulnetz(caller)
        }

        /** What a new address drops (see [setBaseUrl]), to put back when no sign-in there followed. */
        private inner class AddressBefore {
            val base = baseUrl()
            private val stored = prefs.getString("schulnetz-base", null)
            private val webSession = prefs.getString("web-session", null)
            private val reveals = prefs.getStringSet(REVEALED_PENDING_PREF, null)?.toSet()
            private val pendingSignIn = prefs.getString(LINK_PENDING_PREF, null)
            private val tries = prefs.getInt(LINK_PENDING_TRIES_PREF, 0)
            private val listed = connections.value.byId(id)?.baseUrl
            private val wasSignedOut = signedOut

            fun restore() {
                // A null value removes the key.
                prefs.edit().putString("schulnetz-base", stored).putString("web-session", webSession).putStringSet(REVEALED_PENDING_PREF, reveals)
                    .putString(LINK_PENDING_PREF, pendingSignIn).putInt(LINK_PENDING_TRIES_PREF, tries).apply()
                signedOut = wasSignedOut
                if (listed != null) saveRegistry(connections.value.withBaseUrl(id, listed))
            }
        }

        /** [address]: a school address typed for this sign-in. It stays only when the sign-in there worked. */
        suspend fun runVisibleLogin(caller: String, address: String? = null) {
            // A real sign-in ends the demo first; demo data never meets a real account.
            stopDemo()
            schulnetzLog.info("visible login queued caller=$caller lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()}")
            gate.exclusive("visible-login:$caller") {
                // Leaving this address: what the lists hold now is still this school's. Before anything is changed: this may
                // wait for the server, and a sign-in cancelled meanwhile leaves everything as it was.
                if (address != null && !sameSchool(address, baseUrl())) noteListsSeen()
                loginSession = this
                val stillLeaving = schoolDisconnected() && waitingDisconnects().isNotEmpty()
                prefs.edit().putBoolean("school-disconnected", false).apply()
                val before = AddressBefore()
                address?.let(::setBaseUrl)
                var signedIn = false
                try {
                    schulnetzLog.info("visible login acquired caller=$caller slot=${slot.ifBlank { "primary" }} provider=${connection.provider.wire} lockHeld=true holder=${gate.holder.orEmpty()}")
                    // TAM has no stored page ids: its sign-in page shows the signed-in state itself.
                    var openOauth = connection.provider == SchoolProvider.TAM || signedOut || readWebSession() == null
                    if (!openOauth) {
                        if (System.currentTimeMillis() - lastRefreshAt >= 15_000) {
                            schulnetzLog.info("visible login redirected caller=$caller lockHeld=true reason=session-id-present")
                            withContext(Dispatchers.IO) { refreshLocked("button:$caller") }
                        }
                        val session = readWebSession()
                        if (session != null && !signedOut) {
                            showExistingSession(caller, session)
                        } else {
                            openOauth = true
                        }
                    }
                    val intent = if (openOauth) loginIntent() else null
                    if (intent != null) {
                        oauthPermitted = true
                        oauthConsumed = false
                        val done = CompletableDeferred<Boolean>()
                        loginResult = done
                        schulnetzLog.info("visible login start caller=$caller lockHeld=true holder=${gate.holder.orEmpty()} url=${webLoginUrl(baseUrl())}")
                        try {
                            if (!loginRequests.tryEmit(intent)) {
                                schulnetzLog.info("visible login not shown caller=$caller reason=no-subscriber")
                            } else if (withTimeoutOrNull(300_000) { done.await() } == true) {
                                signedIn = true
                                userSignedIn()
                                // The connection is listed once its first sign-in worked.
                                registerConnection(this)
                                // Until the server confirms this school, the phone may bring it there by itself. Noted before the
                                // question about the lists opens: an answer is not judged by the server's old school.
                                if (connection.provider == SchoolProvider.SCHULNETZ) noteSignInPending()
                                if (slot == PRIMARY_SLOT) listsSchoolConnected(baseUrl())
                                withContext(Dispatchers.IO) {
                                    val auth = if (connection.provider == SchoolProvider.SCHULNETZ) runCatching { schoolAuth() }.getOrNull() else null
                                    if (auth != null) {
                                        sendSignIn(auth)
                                            .onSuccess {
                                                link.value = it
                                                prefs.edit().putBoolean(SERVER_NEEDS_REAUTH_PREF, it.linked && it.needsReauth).apply()
                                            }
                                            .onFailure { schulnetzLog.error(it) }
                                    }
                                    refreshLocked("after-visible-login")
                                }
                            } else {
                                schulnetzLog.info("visible login cancelled caller=$caller lockHeld=true")
                                discardPending(this)
                            }
                        } finally {
                            oauthPermitted = false
                            loginResult = null
                            if (loginSession === this) loginSession = null
                        }
                    }
                } finally {
                    // Cancelled or never shown: otherwise every read from now on would ask for another school.
                    if (!signedIn && address != null && baseUrl() != before.base) before.restore()
                    // No new sign-in: the disconnect the server has not heard yet still stands.
                    if (!signedIn && stillLeaving) prefs.edit().putBoolean("school-disconnected", true).apply()
                    if (signedIn) updateDisconnectNotice()
                }
            }
        }

        /** The TAM sign-in page reported a signed-in state (or the user closed it). [method] and [hosts]: how it went (TamLoginTracker). */
        fun finishTamLogin(signedIn: Boolean, html: String = "", method: String = "", hosts: List<String> = emptyList(), credential: TamCredential? = null) {
            schulnetzLog.info("visible login finished caller=activity provider=tam result=${if (signedIn) "signed-in" else "cancelled"} method=${method.ifBlank { "-" }} hosts=${hosts.size} password=${when { credential == null -> "-"; credential.save -> "save"; else -> "not-saved" }}")
            if (signedIn) {
                keepTamPassword(method, credential)
                signedOut = false
                val editor = prefs.edit().putString("tam-signed-in-at", isoNow())
                // The signed-in page can already name the student; otherwise the first read finds it.
                tamPersonId(html)?.let { editor.putString(TAM_PERSON_PREF, it) }
                if (method.isNotBlank()) editor.putString(TAM_LOGIN_METHOD_PREF, method).putString(TAM_LOGIN_HOSTS_PREF, hosts.joinToString(","))
                editor.apply()
                // The user's sign-in starts the silent history over.
                saveSilentState(SilentSignInState(lastAttemptAt = prefs.getLong(SILENT_AT, 0L)))
            }
            loginResult?.complete(signedIn)
        }

        private suspend fun showExistingSession(caller: String, session: WebSession) {
            notices.tryEmit(t(R.string.already_signed_in_schulnetz))
            link.value = link.value.copy(needsReauth = false, lastError = "")
            schulnetzLog.info("visible login shows session caller=$caller lockHeld=true")
            if (System.currentTimeMillis() - lastSessionShownAt < 30_000) return
            lastSessionShownAt = System.currentTimeMillis()
            val intent = sessionViewIntent(session) ?: return
            val done = CompletableDeferred<Boolean>()
            loginResult = done
            viewingSession = true
            try {
                if (!loginRequests.tryEmit(intent)) {
                    schulnetzLog.info("visible session not shown caller=$caller reason=no-subscriber")
                } else {
                    withTimeoutOrNull(300_000) { done.await() }
                }
            } finally {
                viewingSession = false
                loginResult = null
            }
        }

        private fun sessionViewIntent(session: WebSession): Intent? {
            val host = runCatching { java.net.URI(session.baseUrl.ifBlank { baseUrl() }).host }.getOrNull() ?: return null
            val url = pageUrl(session.baseUrl.ifBlank { baseUrl() }, "1", session.id, session.transid)
            return Intent(context, SchulnetzLoginActivity::class.java)
                .putExtra(SchulnetzLoginActivity.EXTRA_URL, url)
                .putExtra(SchulnetzLoginActivity.EXTRA_HOST, host)
                .putExtra(SchulnetzLoginActivity.EXTRA_BASE, session.baseUrl.ifBlank { baseUrl() })
                .putExtra(SchulnetzLoginActivity.EXTRA_VIEW, true)
                .putExtra(SchulnetzLoginActivity.EXTRA_SLOT, slot)
        }

        fun consumeOauthPermit(): Boolean {
            if (!oauthPermitted || oauthConsumed) return false
            oauthConsumed = true
            return true
        }

        fun finishVisibleLogin(session: WebSession?) {
            if (session == null) {
                schulnetzLog.info("visible login finished caller=activity lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()} result=cancelled")
                loginResult?.complete(false)
                return
            }
            val previousId = readWebSession()?.id.orEmpty()
            saveWebSession(session)
            signedOut = false
            // It also ends a pause of the start and grades pages: the user wants a read now.
            val paused = forbiddenPagesKeptNow() - ch.fasrv.fanotes.schulnetz.GRADE_PAGES
            prefs.edit().putString(FORBIDDEN_PAGES_PREF, ch.fasrv.fanotes.schulnetz.forbiddenPagesText(paused)).remove(PAGE_REFUSALS_PREF).apply()
            // The user's sign-in starts the silent history over.
            saveSilentState(SilentSignInState(lastAttemptAt = prefs.getLong(SILENT_AT, 0L)))
            schulnetzLog.info("visible login finished caller=activity lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()} ${sessionChange(previousId, session.id)}")
            loginResult?.complete(true)
        }

        private fun loginIntent(): Intent? {
            val base = baseUrl()
            val host = runCatching { java.net.URI(base).host }.getOrNull() ?: return null
            return Intent(context, SchulnetzLoginActivity::class.java)
                .putExtra(SchulnetzLoginActivity.EXTRA_URL, if (connection.provider == SchoolProvider.TAM) base else webLoginUrl(base))
                .putExtra(SchulnetzLoginActivity.EXTRA_HOST, host)
                .putExtra(SchulnetzLoginActivity.EXTRA_BASE, base)
                .putExtra(SchulnetzLoginActivity.EXTRA_SLOT, slot)
                .putExtra(SchulnetzLoginActivity.EXTRA_PROVIDER, connection.provider.wire)
        }

        private fun keepLoaded(previous: SchulnetzSnapshot, next: SchulnetzSnapshot): SchulnetzSnapshot = ch.fasrv.fanotes.schulnetz.keepAbsenceRead(previous, next).copy(
            grades = ch.fasrv.fanotes.schulnetz.keepGradeRead(previous.grades, next.grades, next.trustedGradeRead()),
            events = next.events.ifEmpty { previous.events },
            exams = next.exams.ifEmpty { previous.exams },
            homework = next.homework.ifEmpty { previous.homework },
            messages = next.messages.ifEmpty { previous.messages },
            vacations = next.vacations.ifEmpty { previous.vacations },
            konto = next.konto.ifEmpty { previous.konto },
            kontoSaldo = next.kontoSaldo.ifBlank { previous.kontoSaldo },
            startMessages = next.startMessages.ifEmpty { previous.startMessages },
            teacherAbsences = ch.fasrv.fanotes.schulnetz.newerTeacherAbsences(next.teacherAbsences, previous.teacherAbsences),
            weekFetched = next.weekFetched.ifEmpty { previous.weekFetched },
            weekRead = next.weekRead.ifEmpty { previous.weekRead },
            weekSpanStart = next.weekSpanStart.ifBlank { previous.weekSpanStart },
            weekSpanEnd = next.weekSpanEnd.ifBlank { previous.weekSpanEnd },
            icalFetchedAt = next.icalFetchedAt.ifBlank { previous.icalFetchedAt },
            revision = previous.revision + 1,
        ).withOwnExams()

        fun clearLoginPrompt() {
            CompanionAlerts.forget(alerts, context, "schulnetz-login-required")
            link.value = link.value.copy(needsReauth = false, lastError = "")
        }

        private fun markLoginRequired() {
            val already = link.value.needsReauth
            val tam = connection.provider == SchoolProvider.TAM
            val title = if (tam) "Bei TAM neu anmelden" else "Bei Schulnetz neu anmelden"
            link.value = link.value.copy(needsReauth = true, lastError = title)
            signedOut = true
            // The widget asks too, calmly, until a newer read comes in.
            context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putLong(widgetReauthKey(slot), System.currentTimeMillis()).apply()
            NextLessonWidget.update(context)
            schulnetzLog.info("login required shown provider=${connection.provider.wire} lockHeld=${gate.isLocked} holder=${gate.holder.orEmpty()}")
            if (!already) {
                CompanionAlerts.show(
                    alerts,
                    context,
                    ch.fasrv.fanotes.schulnetz.linkedChange(
                        "schulnetz-login-required",
                        "event",
                        title,
                        if (tam) "Die Anmeldung beim TAM-Intranet ist abgelaufen." else "Die Microsoft-Anmeldung ist abgelaufen.",
                        targetId = "home",
                    ),
                )
            }
        }

        /** The TAM calendar export the user added (a link with a token, so it is sealed). */
        fun tamCalendarUrl(): String = secrets.get("tam-ics").orEmpty()

        /** Stores or clears the TAM calendar export link; it must be this school's export. */
        fun setTamCalendarUrl(url: String): TamLinkResult = storeTamCalendarLink(url, baseUrl()) { secrets.put("tam-ics", it) }

        /**
         * One TAM read with this connection's own cookies; nothing leaves the device. On a signed-out answer a
         * Microsoft or central-login account signs in silently once and the read is repeated once; a password-form
         * account asks the user at once. Only a failure [noteSilentFailure] confirms asks the user.
         */
        private suspend fun refreshTam(caller: String): Boolean {
            val previous = snapshot.value
            val now = System.currentTimeMillis()
            val lastOk = prefs.getLong(TAM_LAST_OK_PREF, 0L)
            // Opening the app right after a good read (such as the one at the end of a sign-in) reads nothing.
            if (caller == "resume" && lastOk in (now - TAM_FRESH_MS)..now) {
                schulnetzLog.info("tam read skipped caller=$caller reason=fresh")
                return true
            }
            val light = tamReadLight(caller, lastOk, prefs.getLong(TAM_LAST_FULL_PREF, 0L), now)
            prefs.edit().putLong("last-check", now).putString("last-check-error", "").apply()
            var read = readTamOnce(previous, light)
            if (read.problem == TamProblem.SIGNED_OUT) {
                logTamSessionEnd()
                val method = prefs.getString(TAM_LOGIN_METHOD_PREF, "").orEmpty()
                val byPassword = method == TAM_METHOD_FORM && tamPasswordSaved()
                if (tamSilentPossible(method) || byPassword) {
                    val attempt = if (byPassword) passwordTamLogin(caller) else silentTamLogin(caller)
                    if (attempt.outcome == SilentOutcome.SIGNED_IN) {
                        read = readTamOnce(previous, light)
                        if (read.problem == TamProblem.SIGNED_OUT) noteSilentFailure(SilentOutcome.FAILED, caller)
                    } else {
                        noteSilentFailure(attempt.outcome, caller)
                    }
                } else {
                    // A password-form account without a saved password cannot sign in without the user.
                    markLoginRequired()
                }
            }
            when (read.problem) {
                TamProblem.SIGNED_OUT -> Unit
                TamProblem.FAILED -> {
                    prefs.edit().putString("last-check-error", read.snapshot.readErrors.firstOrNull().orEmpty()).apply()
                    link.value = link.value.copy(lastError = read.snapshot.readErrors.firstOrNull().orEmpty(), baseUrl = baseUrl())
                }
                TamProblem.NONE -> {
                    read.setup?.let { prefs.edit().putString(TAM_SETUP_PREF, it.toJson()).apply() }
                    val done = System.currentTimeMillis()
                    prefs.edit().putLong(TAM_LAST_OK_PREF, done).apply { if (!light) putLong(TAM_LAST_FULL_PREF, done) }.apply()
                    signedInAgain()
                    CompanionAlerts.forget(alerts, context, "schulnetz-login-required")
                    link.value = SchulnetzLinkState(linked = true, baseUrl = baseUrl(), displayName = connection.label, lastPollAt = read.snapshot.fetchedAt, settings = notifySettings())
                    // A new semester: the old one's grades are not "removed" grades. What a teacher changed or deleted stays.
                    val basis = if (read.periodChanged) previous.copy(grades = emptyList(), gradeHistory = changedGradeTracks(previous.gradeHistory)) else previous
                    publishSnapshot(basis, read.snapshot, notifySettings())
                    shareTamRead()
                }
            }
            NextLessonWidget.update(context)
            return read.problem == TamProblem.NONE
        }

        private suspend fun readTamOnce(previous: SchulnetzSnapshot, light: Boolean): TamClient.Read {
            val root = baseUrl()
            return withContext(Dispatchers.IO) {
                TamClient(tamTransport(slot), pace = { Thread.sleep(120) }).fetch(
                    root = root,
                    previous = previous,
                    stored = parseTamSetup(prefs.getString(TAM_SETUP_PREF, null)),
                    icsUrl = tamCalendarUrl(),
                    today = java.time.LocalDate.now(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE),
                    now = java.time.Instant.now(),
                    light = light,
                    trace = schulnetzLog::info,
                )
            }
        }

        /** Minutes the session lived: since the sign-in and since the last good request. No names, no ids. */
        private fun logTamSessionEnd() {
            val now = System.currentTimeMillis()
            val signedIn = runCatching { java.time.Instant.parse(prefs.getString("tam-signed-in-at", "").orEmpty()).toEpochMilli() }.getOrDefault(0L)
            val lastOk = prefs.getLong(TAM_LAST_OK_PREF, 0L)
            fun minutes(at: Long) = if (at > 0L && now >= at) ((now - at) / 60_000L).toString() else "-"
            schulnetzLog.info("tam session ended sinceSignInMin=${minutes(signedIn)} sinceLastOkMin=${minutes(lastOk)} method=${prefs.getString(TAM_LOGIN_METHOD_PREF, "").orEmpty().ifBlank { "-" }}")
        }

        /** True when this TAM connection keeps a saved password on the phone. */
        fun tamPasswordSaved(): Boolean = connection.provider == SchoolProvider.TAM &&
            !secrets.get(TAM_SECRET_USER).isNullOrEmpty() && !secrets.get(TAM_SECRET_PASSWORD).isNullOrEmpty()

        /** The user name of the saved TAM password, or null (the sign-in page compares it with the one typed). */
        fun tamSavedUser(): String? = if (tamPasswordSaved()) secrets.get(TAM_SECRET_USER) else null

        /**
         * Deletes the saved TAM password of this connection (the user, a refused password, another sign-in way).
         * False when the sealed file could not be changed now: the password is then never used until the next
         * visible sign-in, so a refused one is not sent again.
         */
        fun forgetTamPassword(reason: String): Boolean {
            val deleted = secrets.put(TAM_SECRET_PASSWORD, null) && secrets.put(TAM_SECRET_USER, null)
            if (deleted) prefs.edit().remove(TAM_PASSWORD_UNCLEAR_PREF).apply()
            else prefs.edit().putInt(TAM_PASSWORD_UNCLEAR_PREF, ch.fasrv.fanotes.schulnetz.TAM_PASSWORD_UNCLEAR_MAX).apply()
            schulnetzLog.info("tam password forgotten reason=$reason deleted=$deleted")
            return deleted
        }

        /**
         * After a visible sign-in: a password-form sign-in the user said to keep (or that updates a kept one) is
         * sealed in this connection's secrets; a Microsoft or central sign-in needs no password, so a kept one goes.
         */
        private fun keepTamPassword(method: String, credential: TamCredential?) {
            if (connection.provider != SchoolProvider.TAM) return
            // The user just signed in: a kept password may be tried again.
            prefs.edit().remove(TAM_PASSWORD_UNCLEAR_PREF).apply()
            if (method.isNotBlank() && method != TAM_METHOD_FORM) { if (tamPasswordSaved()) forgetTamPassword("method-$method"); return }
            if (credential == null) return
            // "Not now": no password is kept, and none of an earlier sign-in either (it may be another account).
            if (!credential.save) { if (tamPasswordSaved()) forgetTamPassword("not-kept"); return }
            if (!tamCredentialUsable(credential.user, credential.password)) return
            val stored = secrets.put(TAM_SECRET_USER, credential.user) && secrets.put(TAM_SECRET_PASSWORD, credential.password)
            if (!stored) forgetTamPassword("storage-failed")
            schulnetzLog.info("tam password kept stored=$stored")
        }

        /**
         * A password-form account with a saved password: the hidden browser opens the school page and, on the login
         * form, types the saved user name and password and sends it, like the user's own tap on "Login". A refused
         * password is deleted at once and the user is asked; after [ch.fasrv.fanotes.schulnetz.TAM_PASSWORD_UNCLEAR_MAX]
         * tries in a row without a clear answer the user is asked too, so TAM never sees the same wrong password often.
         */
        private suspend fun passwordTamLogin(caller: String): SilentAttempt {
            val now = System.currentTimeMillis()
            val state = silentState()
            val unclear = prefs.getInt(TAM_PASSWORD_UNCLEAR_PREF, 0)
            if (!tamPasswordAttemptAllowed(tamPasswordSaved(), unclear)) {
                schulnetzLog.info("tam password login suppressed caller=$caller reason=unclear unclear=$unclear")
                markLoginRequired()
                return SilentAttempt(SilentOutcome.FAILED)
            }
            if (!silentAttemptAllowed(state, now)) {
                schulnetzLog.info("tam password login suppressed caller=$caller reason=backoff failures=${state.failures}")
                return SilentAttempt(SilentOutcome.BACKOFF)
            }
            val user = secrets.get(TAM_SECRET_USER).orEmpty()
            val password = secrets.get(TAM_SECRET_PASSWORD).orEmpty()
            if (!tamCredentialUsable(user, password)) {
                forgetTamPassword("unreadable")
                markLoginRequired()
                return SilentAttempt(SilentOutcome.FAILED)
            }
            val root = baseUrl()
            prefs.edit().putLong(SILENT_AT, now).apply()
            schulnetzLog.info("tam password login attempt caller=$caller failures=${state.failures} unclear=$unclear")
            browser.configureTam(true, emptySet())
            val landed = withContext(Dispatchers.IO) { runCatching { browser.load(root) }.onFailure { schulnetzLog.error(it) }.getOrNull() }
            var outcome = when {
                landed == null -> TamPasswordOutcome.UNSETTLED
                tamSilentOutcome(landed.finalUrl, landed.body, root, landed.error) == SilentOutcome.SIGNED_IN -> TamPasswordOutcome.SIGNED_IN
                tamPasswordForm(landed.body, root) -> null
                else -> tamPasswordOutcome(landed.finalUrl, landed.body, root, landed.error).let { if (it == TamPasswordOutcome.REJECTED) TamPasswordOutcome.FAILED else it }
            }
            var sent = false
            if (outcome == null) {
                sent = true
                val answered = withContext(Dispatchers.IO) { runCatching { browser.submitTamPassword(root, user, password) }.onFailure { schulnetzLog.error(it) }.getOrNull() }
                outcome = when {
                    answered == null -> TamPasswordOutcome.UNSETTLED
                    // The script found no form to fill: nothing was sent.
                    answered.error?.startsWith("tam-password-") == true -> { sent = false; TamPasswordOutcome.FAILED }
                    else -> tamPasswordOutcome(answered.finalUrl, answered.body, root, answered.error)
                }
            }
            schulnetzLog.info("tam password login finished caller=$caller sent=$sent outcome=${outcome.name.lowercase()}")
            return SilentAttempt(settleTamPasswordAnswer(outcome, sent, unclear, state, now))
        }

        /**
         * The bookkeeping after a saved-password sign-in ended with [outcome] ([sent]: the form went out): a refused
         * password is deleted and the user asked; a captcha or code after a sent password, or the unclear tries reaching
         * their limit, stop the tries until the user signs in.
         */
        internal fun settleTamPasswordAnswer(outcome: TamPasswordOutcome, sent: Boolean, unclear: Int, state: SilentSignInState = silentState(), now: Long = System.currentTimeMillis()): SilentOutcome {
            return when (outcome) {
                TamPasswordOutcome.SIGNED_IN -> {
                    runCatching { SchoolCookies.manager(slot).flush() }
                    prefs.edit().putString("tam-signed-in-at", isoNow()).remove(TAM_PASSWORD_UNCLEAR_PREF).apply()
                    signedOut = false
                    saveSilentState(afterSilentAttempt(state, SilentOutcome.SIGNED_IN, now))
                    SilentOutcome.SIGNED_IN
                }
                TamPasswordOutcome.REJECTED -> {
                    // A wrong or changed password is never sent again; the next visible sign-in can keep the new one.
                    forgetTamPassword("refused")
                    markLoginRequired()
                    SilentOutcome.FAILED
                }
                TamPasswordOutcome.INTERACTIVE -> {
                    // After a sent password a captcha or code may mean it was wrong: not sent again until the user signs in.
                    if (sent) prefs.edit().putInt(TAM_PASSWORD_UNCLEAR_PREF, ch.fasrv.fanotes.schulnetz.TAM_PASSWORD_UNCLEAR_MAX).apply()
                    markLoginRequired()
                    SilentOutcome.INTERACTIVE
                }
                TamPasswordOutcome.UNSETTLED, TamPasswordOutcome.FAILED -> {
                    if (sent) prefs.edit().putInt(TAM_PASSWORD_UNCLEAR_PREF, unclear + 1).apply()
                    if (outcome == TamPasswordOutcome.UNSETTLED) SilentOutcome.UNSETTLED else SilentOutcome.FAILED
                }
            }
        }

        /**
         * A silent sign-in to TAM for a Microsoft ("azure") or central-login ("oidc") account: the hidden browser
         * opens the school page; a login page gives the link of the way the user signed in with, which it follows.
         * Same back-off and failure rules as [silentLogin]. The password is never stored or read.
         */
        private suspend fun silentTamLogin(caller: String): SilentAttempt {
            val now = System.currentTimeMillis()
            val state = silentState()
            if (!silentAttemptAllowed(state, now)) {
                schulnetzLog.info("tam silent login suppressed caller=$caller reason=backoff failures=${state.failures}")
                return SilentAttempt(SilentOutcome.BACKOFF)
            }
            val method = prefs.getString(TAM_LOGIN_METHOD_PREF, "").orEmpty()
            val root = baseUrl()
            prefs.edit().putLong(SILENT_AT, now).apply()
            schulnetzLog.info("tam silent login attempt caller=$caller method=$method failures=${state.failures}")
            val hosts = prefs.getString(TAM_LOGIN_HOSTS_PREF, "").orEmpty().split(',').filter { it.isNotBlank() }.toSet()
            browser.configureTam(true, hosts)
            var landed = runCatching { browser.load(root) }.onFailure { schulnetzLog.error(it) }.getOrNull()
            var outcome = if (landed == null) SilentOutcome.UNSETTLED else tamSilentOutcome(landed.finalUrl, landed.body, root, landed.error)
            if (landed != null && outcome == SilentOutcome.FAILED && tamLoginPage(landed.body)) {
                val link = tamSilentLoginLink(landed.body, method)
                if (link == null) {
                    schulnetzLog.info("tam silent login no-link caller=$caller")
                } else {
                    landed = runCatching { browser.load(link) }.onFailure { schulnetzLog.error(it) }.getOrNull()
                    outcome = if (landed == null) SilentOutcome.UNSETTLED else tamSilentOutcome(landed.finalUrl, landed.body, root, landed.error)
                }
            }
            schulnetzLog.info("tam silent login finished caller=$caller outcome=${outcome.name.lowercase()} final=${pageToken(landed?.finalUrl.orEmpty())}")
            if (outcome != SilentOutcome.SIGNED_IN) return SilentAttempt(outcome)
            runCatching { SchoolCookies.manager(slot).flush() }
            prefs.edit().putString("tam-signed-in-at", isoNow()).apply()
            signedOut = false
            saveSilentState(afterSilentAttempt(state, SilentOutcome.SIGNED_IN, now))
            return SilentAttempt(SilentOutcome.SIGNED_IN)
        }

        private suspend fun refreshLocally(previous: SchulnetzSnapshot): Boolean {
            val stored = readLocalToken() ?: return false
            val lease = readLease()
            val claimed = localRefreshLease(serverLinked = false, lease, deviceId(), System.currentTimeMillis()) ?: return false
            writeLease(claimed)
            val access: SchulnetzTokens = try {
                if (stored.accessToken.isNotBlank() && stored.accessExpiresAt > System.currentTimeMillis() + 30_000) {
                    SchulnetzTokens(stored.accessToken, stored.refreshToken, null, null)
                } else {
                    client.refresh(stored.baseUrl, stored.refreshToken, stored.deviceId)
                }
            } catch (_: Exception) {
                link.value = link.value.copy(needsReauth = true, lastError = "reauth", reachable = false)
                return false
            }
            writeLocalToken(stored.copy(refreshToken = access.refreshToken.ifBlank { stored.refreshToken }, accessToken = access.accessToken, accessExpiresAt = System.currentTimeMillis() + ((access.expiresInSeconds ?: 600) - 60) * 1000))
            val raw = client.fetchRaw(stored.baseUrl, access.accessToken, previous)
            val parsed = parseRawSnapshot(raw, isoNow())
            val events = if (raw.eventsFetched && raw.eventMin.isNotBlank() && raw.eventMax.isNotBlank()) {
                ch.fasrv.fanotes.schulnetz.applyEventWindow(previous.events, parsed.events, raw.eventMin, raw.eventMax)
            } else {
                previous.events.ifEmpty { parsed.events }
            }
            val windowRead = raw.eventsFetched && raw.eventMin.isNotBlank() && raw.eventMax.isNotBlank()
            val weekFetched = if (windowRead) {
                ch.fasrv.fanotes.schulnetz.stampWeeks(previous.weekFetched, raw.eventMin, raw.eventMax, parsed.fetchedAt)
            } else {
                previous.weekFetched
            }
            val seededRead = previous.weekRead.ifEmpty {
                ch.fasrv.fanotes.schulnetz.confirmedLessonStamps(previous.events, previous.weekFetched, emptyMap())
            }
            val weekRead = if (windowRead) {
                ch.fasrv.fanotes.schulnetz.stampWeeks(seededRead, raw.eventMin, raw.eventMax, parsed.fetchedAt)
            } else {
                seededRead
            }
            val next = parsed.copy(
                revision = previous.revision + 1,
                examWeekFetched = if (!raw.exams.isNullOrBlank() && (parsed.exams.isNotEmpty() || raw.exams?.trim() == "[]")) {
                    previous.examWeekFetched.toMutableMap().apply {
                        for (week in weekFetched.keys + (previous.exams + parsed.exams).mapNotNull { ch.fasrv.fanotes.schulnetz.weekMondayKey(it.start) }) {
                            if (parsed.exams.any { ch.fasrv.fanotes.schulnetz.weekMondayKey(it.start) == week } ||
                                previous.exams.none { ch.fasrv.fanotes.schulnetz.weekMondayKey(it.start) == week }) put(week, parsed.fetchedAt)
                        }
                    }
                } else previous.examWeekFetched,
                events = events,
                weekFetched = weekFetched,
                weekRead = weekRead,
                weekSpanStart = raw.weekSpanStart.ifBlank { previous.weekSpanStart },
                weekSpanEnd = raw.weekSpanEnd.ifBlank { previous.weekSpanEnd },
                icalFetchedAt = previous.icalFetchedAt,
            )
            publishSnapshot(previous, next, notifySettings())
            vault.write(sp(SNAPSHOT_VAULT_PATH), next.toNormalizedJson(withHistory = false).encodeToByteArray())
            engine.notifyLocalChange()
            return true
        }

        /**
         * The grade history of the snapshot being published. A server-linked connection takes the server's
         * (or keeps what it had); any other connection (TAM, no server link) keeps its own history on the
         * device with the server's rules. A kept (untrusted or partial) grade list removes nothing.
         */
        private fun gradeHistoryFor(previous: SchulnetzSnapshot?, incoming: SchulnetzSnapshot, kept: List<ch.fasrv.fanotes.schulnetz.SchoolGrade>): List<ch.fasrv.fanotes.schulnetz.GradeTrack> {
            if (schoolLinked()) return incoming.gradeHistory.ifEmpty { previous?.gradeHistory.orEmpty() }
            val took = kept === incoming.grades
            return ch.fasrv.fanotes.schulnetz.updateGradeHistory(
                history = previous?.gradeHistory.orEmpty(),
                previousGrades = ch.fasrv.fanotes.schulnetz.gradeHistoryBase(previous, incoming.copy(grades = kept)),
                nextGrades = kept,
                at = isoNow(),
                trusted = took && incoming.trustedGradeRead(),
            )
        }

        private fun publishSnapshot(previous: SchulnetzSnapshot?, incoming: SchulnetzSnapshot, settings: NotifySettings) {
            if (demoActive() || incoming.isDemo()) return
            val keptGrades = ch.fasrv.fanotes.schulnetz.keepGradeRead(previous?.grades.orEmpty(), incoming.grades, incoming.trustedGradeRead())
            val next = incoming.copy(grades = keptGrades, gradeHistory = gradeHistoryFor(previous, incoming, keptGrades))
            val hidden = hiddenLessons()
            val local = notifySettings()
            val effective = settings.copy(guessGrades = local.guessGrades)
            val prior = previous?.takeIf { it.fetchedAt.isNotBlank() || it.grades.isNotEmpty() || it.events.isNotEmpty() }
            val baseline = android.util.AtomicFile(slotFile(context, slot, "school-agenda-baseline.json"))
            val stored = runCatching { parseAgendaBaseline(baseline.readFully().decodeToString()) }.getOrDefault(emptyMap())
            val read = prepareAgendaRead(stored, next)
            val bytes = agendaBaselineJson(read.weeks).encodeToByteArray()
            val output = baseline.startWrite()
            try {
                output.write(bytes)
                baseline.finishWrite(output)
            } catch (error: Throwable) {
                baseline.failWrite(output)
                throw error
            }
            // Baselines are durable before any notification diff or dispatch, including first covered weeks.
            val before = read.comparison(prior)
            // Fallback check: drop a disabled school alert before it can be posted. An empty list still stores the snapshot below.
            val raw = diffSnapshots(before, next, effective)
                .filter { schoolAlertGate(effective, it, notificationsPermitted = true) == AlertGate.DELIVER }
                .filterNot { changeIsHidden(it, hidden) }
            // A TAM connection has no server feed: its own changes go to the history, as server notices do (same ids, so no doubles).
            if (connection.provider == SchoolProvider.TAM) recordHistory(raw, effective.guessGrades)
            val allowed = CompanionAlerts.notificationsAllowed(context)
            val changes = if (allowed || readGradeLedger(context, slot) == null) {
                CompanionAlerts.settledChanges(alerts, context, raw, prior?.grades.orEmpty() + next.grades)
            } else {
                emptyList()
            }
            if (allowed && effective.guessGrades) addUnrevealedGrades(newGradeTargetIds(changes))
            snapshot.value = next
            writeCache(next)
            if (allowed) CompanionAlerts.showAll(alerts, context, changes, gradeKeysSettled = true)
            NextLessonWidget.update(context)
        }

        /** Notices from a push, shown before any request; the cursor moves with the pull that follows. */
        fun showPushedChanges(json: String) {
            if (demoActive() || schoolDisconnected()) return
            applyServerChanges(json, advanceCursor = false)
        }

        private fun applyServerChanges(json: String, advanceCursor: Boolean = true) {
            val obj = parseJson(json) as? JsonValue.Obj ?: return
            val mine = probeDeviceKey(fcmToken().orEmpty())
            val items = obj.array("changes")?.items.orEmpty().mapNotNull { item ->
                val change = item as? JsonValue.Obj ?: return@mapNotNull null
                val id = change.string("id").orEmpty()
                if (isNotificationProbe(id)) {
                    val device = change.string("device").orEmpty()
                    if (mine.isBlank() || device != mine) return@mapNotNull null
                }
                changeFromObj(change)
            }
            // The history keeps every delivered notice, whether or not an alert is shown for it.
            recordHistory(items, notifySettings().guessGrades)
            if (!CompanionAlerts.notificationsAllowed(context)) {
                if (readGradeLedger(context, slot) == null) CompanionAlerts.settledChanges(alerts, context, items, snapshot.value.grades)
                return
            }
            val settings = notifySettings()
            val guess = settings.guessGrades
            // Foreground and background delivery both arrive here. The filter runs before show.
            val visible = CompanionAlerts.settledChanges(
                alerts,
                context,
                items.filter { schoolAlertGate(settings, it, notificationsPermitted = true) == AlertGate.DELIVER }
                    .filterNot { changeIsHidden(it, hiddenLessons()) },
                snapshot.value.grades,
            )
            if (guess) addUnrevealedGrades(newGradeTargetIds(visible))
            CompanionAlerts.showAll(alerts, context, visible, gradeKeysSettled = true)
            val maxRevision = obj.array("changes")?.items.orEmpty().mapNotNull { item ->
                (item as? JsonValue.Obj)?.double("revision")?.toLong()
            }.maxOrNull()
            if (advanceCursor && maxRevision != null) prefs.edit().putLong("change-cursor", maxRevision).apply()
        }

        private fun readCachedSnapshot(): SchulnetzSnapshot {
            val file = snapshotFile(context, slot)
            if (!file.isFile) return SchulnetzSnapshot()
            return runCatching { parseNormalizedSnapshot(file.readText()) }.getOrNull() ?: SchulnetzSnapshot()
        }

        private fun writeCache(value: SchulnetzSnapshot) {
            // The demo is never stored.
            if (value.isDemo()) return
            val file = snapshotFile(context, slot)
            // Write beside the cache and rename over it, so a process kill mid-write never leaves a
            // truncated cache that reads back as "no school data".
            val temp = File(file.parentFile, "${file.name}.tmp")
            temp.writeText(value.toNormalizedJson())
            if (!temp.renameTo(file)) {
                file.writeText(value.toNormalizedJson())
                temp.delete()
            }
        }

        private fun readLocalToken(): LocalToken? {
            val text = vault.read(sp(LOCAL_TOKEN_PATH))?.decodeToString() ?: return null
            val obj = runCatching { parseJson(text) as? JsonValue.Obj }.getOrNull() ?: return null
            val refresh = obj.string("refreshToken").orEmpty()
            if (refresh.isBlank()) return null
            return LocalToken(
                baseUrl = normalizeSchoolBase(obj.string("baseUrl").orEmpty()) ?: return null,
                deviceId = obj.string("deviceId").orEmpty().ifBlank { deviceId() },
                refreshToken = refresh,
                accessToken = obj.string("accessToken").orEmpty(),
                accessExpiresAt = obj.double("accessExpiresAt")?.toLong() ?: 0L,
            )
        }

        fun writeLocalToken(token: LocalToken) {
            val body = buildString {
                append("{\"baseUrl\":").append(escapeJson(token.baseUrl))
                append(",\"deviceId\":").append(escapeJson(token.deviceId))
                append(",\"refreshToken\":").append(escapeJson(token.refreshToken))
                append(",\"accessToken\":").append(escapeJson(token.accessToken))
                append(",\"accessExpiresAt\":").append(token.accessExpiresAt)
                append('}')
            }
            vault.write(sp(LOCAL_TOKEN_PATH), body.encodeToByteArray())
        }

        private fun rememberRevision(revision: Long) {
            if (revision <= 0L) return
            val current = prefs.getLong("change-cursor", 0L)
            if (revision > current) prefs.edit().putLong("change-cursor", revision).apply()
        }

        private fun readGuestFile(): SchoolAuth? {
            // Sealed copy first; an older plain file moves into the sealed store on first read.
            val sealed = secrets.get("guest")
            val text = sealed ?: guestFile.takeIf { it.isFile }?.readText() ?: return null
            val obj = runCatching { parseJson(text) as? JsonValue.Obj }.getOrNull() ?: return null
            val id = obj.string("accountId").orEmpty()
            val token = obj.string("token").orEmpty()
            if (!id.matches(Regex("^[a-f0-9]{32}$")) || !token.matches(Regex("^[A-Za-z0-9_-]{40,80}$"))) return null
            if (sealed == null && secrets.put("guest", text)) guestFile.delete()
            return SchoolAuth(id, token, guest = true)
        }

        private fun writeGuestFile(auth: SchoolAuth) {
            val body = "{\"accountId\":${escapeJson(auth.accountId)},\"token\":${escapeJson(auth.token)}}"
            // Plain file only when the keystore refuses, so the identity is never lost.
            if (secrets.put("guest", body)) guestFile.delete() else ch.fasrv.fanotes.vault.writeFileAtomically(guestFile, body.encodeToByteArray())
        }

        private fun deleteGuestFile() {
            secrets.put("guest", null)
            guestFile.delete()
        }

        /**
         * True while routes made on this phone's own identity still wait to move to the account. An identity without
         * routes, or one the server no longer knows, holds nothing up. Otherwise only a server that cannot be reached
         * or refuses does, and no time passing lets the account's list through: that would cost these routes.
         */
        internal suspend fun routesWaiting(): Boolean {
            if (slot != PRIMARY_SLOT) return false
            val guest = readGuestFile() ?: return false
            return withContext(Dispatchers.IO) {
                runCatching { ch.fasrv.fanotes.commute.parseCommuteState(client.commuteRaw(guest)) }
                    .fold({ it == null || it.routes.isNotEmpty() }, { (it as? SchulnetzHttpException)?.status != 401 })
            }
        }

        suspend fun ensureGuest(): SchoolAuth = guestLock.withLock {
            if (demoActive()) throw DemoModeException()
            readGuestFile()?.let { return@withLock it }
            val created = withContext(Dispatchers.IO) { client.createGuest() }
            writeGuestFile(created)
            created
        }

        internal suspend fun adoptGuest(account: SchoolAuth) {
            if (readGuestFile() == null) return
            // A school disconnected on this identity must not move to the account: that is sent first.
            if (waitingDisconnects().any { it.account.isEmpty() }) {
                withContext(Dispatchers.IO) { sendDisconnects(fresh = false) }
                if (waitingDisconnects().any { it.account.isEmpty() } || readGuestFile() == null) return
            }
            guestLock.withLock {
                val guest = readGuestFile() ?: return@withLock
                runCatching { withContext(Dispatchers.IO) { client.adopt(account, guest.accountId, guest.token, notifySettings().guessGrades) } }
                    .onSuccess { revision ->
                        // The account may keep another school than this phone's: the next status says.
                        if (schoolLinked()) noteSignInPending()
                        deleteGuestFile()
                        rememberRevision(revision)
                        commute.routesMoved()
                        if (commute.state.value.moving) scope.launch { commute.refresh(force = true, withRoutes = true) }
                    }
                    .onFailure { schulnetzLog.error(it) }
            }
        }

        /** FaNotes session when signed in, otherwise the anonymous device identity. */
        suspend fun schoolAuth(): SchoolAuth {
            if (demoActive()) throw DemoModeException()
            // Only connection one belongs to the FaNotes account; every further connection has its
            // own anonymous server identity, so its data never mixes with another connection's.
            if (slot == PRIMARY_SLOT) accountAuthOverride?.let { return it }
            val session = if (slot == PRIMARY_SLOT) engine.currentSession() else null
            if (session != null) {
                val account = SchoolAuth(session.accountId, session.token, false)
                adoptGuest(account)
                return account
            }
            return ensureGuest()
        }

        /** Copy school data onto a guest identity and move this device's push token before sign-out. */
        suspend fun detachKeepingSchool() {
            if (slot != PRIMARY_SLOT) return
            val session = engine.currentSession() ?: return
            detachToGuest(SchoolAuth(session.accountId, session.token, false))
        }

        internal suspend fun detachToGuest(account: SchoolAuth) {
            // A school the user disconnected must not be copied along while the server has not heard it.
            if (waitingDisconnects().any { it.account == account.accountId }) {
                withContext(Dispatchers.IO) { sendDisconnects(fresh = false) }
                if (waitingDisconnects().any { it.account == account.accountId }) return
            }
            val guest = ensureGuest()
            runCatching {
                withContext(Dispatchers.IO) {
                    client.detach(account, guest.accountId, guest.token, globalPrefs.getString("fcm-token", null))
                }
            }.onSuccess {
                // The guest is a copy of the account's school, which need not be this phone's. It belongs to this phone alone.
                if (schoolLinked()) noteSignInPending()
                rememberRevision(it)
            }.onFailure { schulnetzLog.error(it) }
        }

        /** Remove the anonymous identity's server data and this device's school cache. Tasks and calendar stay. */
        suspend fun deleteKantiData(hidesMarks: Boolean) {
            val auth = readGuestFile() ?: ensureGuest()
            if (auth.guest) withContext(Dispatchers.IO) { client.deleteGuest(auth) }
            saveWaiting(waitingDisconnects().filter { it.account.isNotEmpty() })
            CompanionAlerts.forgetAll(alerts, context)
            // Kept: the school's public address, filled in again at the next connection, and hidden marks staying hidden.
            val school = prefs.getString("schulnetz-base", null)
            wipeStorage()
            prefs.edit().apply {
                school?.let { putString("schulnetz-base", it) }
                if (hidesMarks) putBoolean(GUESS_GRADES_PREF, true)
            }.commit()
            dropSignInFromAccount()
            ensureGuest()
        }

        private fun clearSchoolCache() {
            prefs.edit()
                .putBoolean("school-disconnected", false)
                .remove("web-session")
                .remove("push-topic")
                .remove("push-server")
                .remove("school-linked")
                .remove(LINK_PENDING_PREF)
                .remove("change-cursor")
                .remove(AGENDA_PENDING_PREF)
                .apply()
            signedOut = false
            snapshotFile(context, slot).delete()
            android.util.AtomicFile(slotFile(context, slot, "school-agenda-baseline.json")).delete()
            gradeLedgerFile(context, slot).delete()
            listOf(sp(LOCAL_TOKEN_PATH), sp(LEASE_PATH), sp(SNAPSHOT_VAULT_PATH)).forEach { path ->
                if (vault.exists(path)) vault.delete(path)
            }
            snapshot.value = SchulnetzSnapshot()
            link.value = SchulnetzLinkState(baseUrl = baseUrl())
            CompanionAlerts.retireLegacyPush(context)
            rearmSchoolDelivery()
        }

        /** After the FaNotes account was deleted on the server, its school data there is gone too: drop the local copy. */
        fun forgetSchoolOfDeletedAccount() {
            if (tamPasswordSaved()) forgetTamPassword("account-deleted")
            // The deletion took the account's school data with it.
            saveWaiting(waitingDisconnects().filter { it.account.isEmpty() })
            clearSchoolCache()
        }

        fun schoolDisconnected(): Boolean = prefs.getBoolean("school-disconnected", false)

        /** [serverDropped]: what [unlinkOnServer] returned. A link still there keeps its settings and what is unsent. */
        fun disconnectSchool(serverDropped: Boolean = false) {
            if (tamPasswordSaved()) forgetTamPassword("disconnect")
            refusedOtherSchool = false
            val editor = prefs.edit()
            if (serverDropped) editor.resendSettings()
            editor.remove(LINK_PENDING_PREF).putBoolean("school-disconnected", true).remove("web-session").remove("push-topic").remove("push-server").remove("school-linked").remove(AGENDA_PENDING_PREF).apply()
            signedOut = true
            clearLocalLink()
            dropSignInFromAccount()
            CompanionAlerts.retireLegacyPush(context)
            rearmSchoolDelivery()
            CompanionAlerts.forget(alerts, context, "schulnetz-login-required")
            link.value = SchulnetzLinkState(baseUrl = baseUrl())
        }

        fun clearLocalLink() {
            if (vault.exists(sp(LOCAL_TOKEN_PATH))) vault.delete(sp(LOCAL_TOKEN_PATH))
            if (vault.exists(sp(LEASE_PATH))) vault.delete(sp(LEASE_PATH))
            engine.notifyLocalChange()
        }

        /**
         * A disconnect or removal the user confirmed takes the stored sign-in and its lock out of the FaNotes account too: a
         * synced file that is missing without a mark is downloaded again. Told also when the copy here is gone already, since
         * the account may still hold one. A sign-in written on another device since stays: the server does not delete a version
         * this phone has not seen. Never the snapshot or the user's own school files, and never from [wipeStorage], which also
         * empties a slot nobody disconnected. Does not wait for the engine, so any thread may call it.
         */
        private fun dropSignInFromAccount() = engine.goneHere(listOf(sp(LOCAL_TOKEN_PATH), sp(LEASE_PATH)))

        private fun deleteLocalToken() {
            if (vault.exists(sp(LOCAL_TOKEN_PATH))) vault.delete(sp(LOCAL_TOKEN_PATH))
        }

        private fun readLease(): RefreshLease? {
            val text = vault.read(sp(LEASE_PATH))?.decodeToString() ?: return null
            val obj = runCatching { parseJson(text) as? JsonValue.Obj }.getOrNull() ?: return null
            val holder = obj.string("holderId").orEmpty()
            if (holder.isBlank()) return null
            return RefreshLease(holder, obj.double("untilEpochMs")?.toLong() ?: 0L)
        }

        private fun writeLease(lease: RefreshLease) {
            vault.write(sp(LEASE_PATH), """{"holderId":${escapeJson(lease.holderId)},"untilEpochMs":${lease.untilEpochMs}}""".encodeToByteArray())
        }
    }
}

internal fun diagnosticEntryAllowed(name: String, includeCaptures: Boolean): Boolean {
    if (name == "device.txt" || name == "schulnetz.log") return true
    if (!includeCaptures) return false
    return name == "last-page.html" || name.startsWith("captures/")
}

/** How a sign-in changed the Schulnetz session, for the log: never the session ids themselves (they reach shared diagnostics). */
internal fun sessionChange(previous: String, next: String): String =
    "previous=${if (previous.isBlank()) "none" else "set"} changed=${previous != next}"

private fun fingerprint(value: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
    return digest.joinToString("") { "%02x".format(it) }.take(32)
}

/** Thrown instead of any school or server call while the demo is shown. */
class DemoModeException : IllegalStateException("Demo-Modus: keine Verbindung zu Schulnetz oder Server")

/**
 * Whether a connection shows as connected before the server answered: what is already known, a TAM sign-in,
 * or a Schulnetz link the server confirmed earlier (stored as "school-linked" until a disconnect).
 */
internal fun linkedOnStart(current: Boolean, tamSignedIn: Boolean, serverConfirmed: Boolean): Boolean =
    current || tamSignedIn || serverConfirmed

/** What one refresh achieved: [dataOk] new or confirmed data arrived; [ownReadOk] the phone's own Schulnetz read returned a snapshot. */
private class RefreshResult(val dataOk: Boolean, val ownReadOk: Boolean)
