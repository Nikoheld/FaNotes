package ch.fasrv.fanotes.companion

import androidx.compose.runtime.mutableStateMapOf
import ch.fasrv.fanotes.schulnetz.CourseSummary
import ch.fasrv.fanotes.schulnetz.PromotionRule
import ch.fasrv.fanotes.schulnetz.promotionRule
import ch.fasrv.fanotes.schulnetz.tamSchoolRoot
import ch.fasrv.fanotes.schulnetz.MAX_CONNECTIONS
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.vault.fileKindOf
import ch.fasrv.fanotes.vault.FileTooLargeException
import ch.fasrv.fanotes.vault.UPLOAD_MAX_BYTES
import ch.fasrv.fanotes.vault.isNotePath
import ch.fasrv.fanotes.vault.readBounded
import ch.fasrv.fanotes.schulnetz.DiagnosticTrace
import ch.fasrv.fanotes.schulnetz.diagnosticSyncKey
import ch.fasrv.fanotes.schulnetz.diagnosticAlertStatus
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.CollectiveGrade
import ch.fasrv.fanotes.schulnetz.DeskPrefs
import ch.fasrv.fanotes.schulnetz.cleaned
import ch.fasrv.fanotes.schulnetz.normalized
import ch.fasrv.fanotes.schulnetz.GradeAdjustment
import ch.fasrv.fanotes.schulnetz.GradeBook
import ch.fasrv.fanotes.schulnetz.HiddenLesson
import ch.fasrv.fanotes.schulnetz.HypotheticalGrade
import ch.fasrv.fanotes.schulnetz.OwnGrade
import ch.fasrv.fanotes.schulnetz.NotifySettings
import ch.fasrv.fanotes.schulnetz.aligned
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.hideOnce
import ch.fasrv.fanotes.schulnetz.hideSeries
import ch.fasrv.fanotes.schulnetz.homeNavId
import ch.fasrv.fanotes.schulnetz.presentedNavBar
import ch.fasrv.fanotes.schulnetz.startTabId
import ch.fasrv.fanotes.schulnetz.SCHULNETZ_USER_AGENT
import ch.fasrv.fanotes.schulnetz.SSO_COOKIE_URLS
import ch.fasrv.fanotes.schulnetz.cookieNames
import ch.fasrv.fanotes.schulnetz.extractWebSession
import ch.fasrv.fanotes.schulnetz.normalizeSchoolBase
import ch.fasrv.fanotes.schulnetz.redactSchulnetzSecrets
import ch.fasrv.fanotes.schulnetz.stripPhpSession
import ch.fasrv.fanotes.schulnetz.timetableAnchor
import ch.fasrv.fanotes.schulnetz.usesWebsiteSession
import ch.fasrv.fanotes.schulnetz.webLoginUrl
import ch.fasrv.fanotes.commute.Route
import ch.fasrv.fanotes.commute.Trip
import ch.fasrv.fanotes.commute.commuteHiddenLabels
import ch.fasrv.fanotes.commute.movedItem
import ch.fasrv.fanotes.commute.newCommuteRoute
import ch.fasrv.fanotes.vault.VaultNode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.delay
import kotlinx.coroutines.Job
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.withLock
import android.webkit.CookieManager
import java.io.File
import java.net.URI
import java.time.LocalDate
import java.util.UUID

/** Identity-compared inputs of the hidden-labels sync, so the flow never compares whole snapshots. */
private class HiddenLabelsKey(val snapshot: SchulnetzSnapshot, val hidden: List<HiddenLesson>, val hasRoutes: Boolean) {
    override fun equals(other: Any?) = other is HiddenLabelsKey && snapshot === other.snapshot && hidden == other.hidden && hasRoutes == other.hasRoutes
    override fun hashCode() = 0
}

/** What picking files did: [added] are in the vault (not yet on the server), [signedIn] says whether they go up at all. */
private data class UploadOutcome(val added: Int, val tooLarge: List<String>, val failed: List<String>, val signedIn: Boolean)

class CompanionModel(val graph: CompanionGraph) : ViewModel() {
    var desk by mutableStateOf(ch.fasrv.fanotes.schulnetz.DeskPrefs(theme = graph.themeId()))
    var hidden by mutableStateOf(emptyList<ch.fasrv.fanotes.schulnetz.HiddenLesson>())
    /** Last known Mensa menu (only read while the start-page card is switched on). */
    var mensa by mutableStateOf<ch.fasrv.fanotes.schulnetz.MensaFeed?>(null)
    /** True while a Mensa request runs (drives the pull-to-refresh indicator of the week screen). */
    var mensaRefreshing by mutableStateOf(false)
        private set
    var plannedAbsences by mutableStateOf(emptyList<ch.fasrv.fanotes.schulnetz.PlannedAbsence>())
    var route by mutableStateOf(CompanionRoute())
        private set
    private var startTabApplied = false
    private var history = emptyList<CompanionRoute>()
    var localAccess by mutableStateOf(graph.localAccess())
    var notesAccount by mutableStateOf(graph.engine.state.value.account != null)
    var offerUpload by mutableStateOf(false)
    var pendingSchoolConnect by mutableStateOf(false)
    fun shownBar(): List<String> = presentedNavBar(desk.navBar, notesAccount)
    var plannerTasks by mutableStateOf(false)
    /** Direction of the last route change. Read by the screen transition only. */
    var navMove: NavMove = NavMove.Tab
    /** First run only. Users who already used Kanti+ (local access or an account) never see it. */
    var onboardingActive by mutableStateOf(needsOnboarding(graph.onboardingVersion(), graph.localAccess(), graph.engine.state.value.account != null))
    var onboardingReplay by mutableStateOf(false)
    /** True once the sync engine has restored any saved account, so onboarding never flashes for it. */
    var accountChecked by mutableStateOf(false)
    var snowfall by mutableStateOf(graph.snowfall())
    var notifyTipDismissed by mutableStateOf(graph.notifyTipDismissed())
    var taskSource by mutableStateOf("open")
    var tree by mutableStateOf<List<VaultNode>>(emptyList())
    var loading by mutableStateOf(true)
    var loadError by mutableStateOf<String?>(null)
    var editor by mutableStateOf<NoteEditorController?>(null)
        private set
    private val writes = kotlinx.coroutines.sync.Mutex()
    /** Work that could not be saved, kept on this phone (see [RecoveryList]). */
    val recovery by lazy {
        RecoveryList(graph, viewModelScope, openCopy = { editor?.openRecoveryFile }, say = { message = it }) { path ->
            reload()
            // Opened only for a user who is still looking at the list; anyone who left finds it in the library.
            if (route.page == Page.Recovery) openNote(path)
        }
    }
    private var reloadJob: kotlinx.coroutines.Job? = null
    private var deskGeneration = 0L
    private var deskPending = 0
    private val searchCache = object : android.util.LruCache<String, Pair<Long, String>>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Pair<Long, String>) = value.second.length.coerceAtMost(Int.MAX_VALUE / 2) * 2
    }
    /** One preview decodes at a time: rows of a scrolled list would otherwise parse several notes in parallel. */
    private val previewDispatcher = Dispatchers.IO.limitedParallelism(1)

    /** Previews are counted by estimated bytes, not entries: a few MB in all, however many notes scroll past. */
    private val previewCache = object : android.util.LruCache<String, Pair<Long, NotePreview>>(PREVIEW_CACHE_BYTES) {
        override fun sizeOf(key: String, value: Pair<Long, NotePreview>) = value.second.estimatedBytes()
    }

    /** Frees every preview and thumbnail cache so a note that is about to be parsed has the most heap. */
    fun releaseListMemory() {
        previewCache.evictAll(); searchCache.evictAll(); CompanionImageCache.clearInk()
    }

    fun select(destination: Destination) {
        selectNav(when (destination) {
            Destination.Today -> "today"
            Destination.Planner -> "planner"
            Destination.Notes -> "notes"
            Destination.School -> "school"
        })
    }
    fun selectNav(id: String) {
        if (askBeforeDroppingRoute { selectNav(id) }) return
        val safe = if (!notesAccount && startTabId(id) == "notes") "today" else id
        val placement = navPlacement(safe)
        history = emptyList()
        navMove = NavMove.Tab
        plannerTasks = placement.plannerTasks
        route = placement.route
        highlightIds = emptySet()
        focusCourseId = ""
    }
    fun navigate(page: Page) {
        navMove = NavMove.Forward
        history = history + route
        route = route.copy(page = page)
    }
    fun openSettings() {
        if ("settings" in shownBar()) selectNav("settings")
        else navigate(Page.Settings)
    }
    fun atNavRoot(): Boolean = isAtNavRoot(route, plannerTasks, desk.startTab, shownBar(), noteFolder, history.isNotEmpty())
    /**
     * The route [back] would land on, for the predictive back preview; null when back leaves the route
     * unchanged (notes folder up) or does nothing. Mirrors [back] and must stay in step with it.
     */
    fun backPreview(): CompanionRoute? {
        // Back only asks there, so no page is drawn underneath.
        if (route.page == Page.CommuteEdit && routeTyped()) return null
        if (history.isNotEmpty()) return history.last()
        if (route.page == Page.Course) return route.copy(page = Page.Grades)
        if (route.destination == Destination.Notes && noteFolder.isNotBlank()) return null
        val bar = shownBar()
        val chrome = navChromeId(route, plannerTasks, bar)
        val home = homeNavId(desk.startTab, bar)
        if (chrome != null && chrome in bar) return if (chrome != home) navPlacement(home).route else null
        if (route.page != null) return route.copy(page = null)
        return if (chrome != home) navPlacement(home).route else null
    }
    fun back() {
        graph.trail.action("back")
        // A running route save is waited out: its end goes back by itself.
        if (route.page == Page.CommuteEdit && (commuteSaving && routeTyped() || askBeforeDroppingRoute(::back))) return
        navMove = NavMove.Back
        if (history.isNotEmpty()) {
            route = history.last()
            history = history.dropLast(1)
            return
        }
        if (route.page == Page.Course) {
            route = route.copy(page = Page.Grades)
            return
        }
        if (route.destination == Destination.Notes && noteFolder.isNotBlank()) {
            openFolder(noteFolder.substringBeforeLast('/', ""))
            return
        }
        val bar = shownBar()
        val chrome = navChromeId(route, plannerTasks, bar)
        val home = homeNavId(desk.startTab, bar)
        if (chrome != null && chrome in bar) {
            if (chrome != home) selectNav(home)
            return
        }
        if (route.page != null) {
            route = route.copy(page = null)
            return
        }
        if (chrome != home) selectNav(home)
    }
    fun continueLocally() { localAccess = true; graph.setLocalAccess(true); message = null }

    /** Demo only without a school link or FaNotes account, so invented data never meets a real one. */
    fun canStartDemo(): Boolean = !demo && !notesAccount && !link.linked

    fun startDemo() {
        if (!canStartDemo() || !graph.startDemo()) { message = t(R.string.demo_unavailable); return }
        demo = true
        snapshot = graph.snapshot.value
        link = graph.link.value
        schoolReady = true
        if (onboardingActive) finishOnboarding() else continueLocally()
    }

    /** The preview account (see [isPreviewLogin]): the demo, opened on Heute. Nothing is sent to a server. */
    private fun openPreview() {
        if (!demo) startDemo()
        if (!demo) return
        email = ""
        password = ""
        message = null
        history = emptyList()
        route = CompanionRoute(Destination.Today)
    }

    fun stopDemo() {
        if (!demo) return
        graph.stopDemo()
        demo = false
        snapshot = graph.snapshot.value
        link = graph.link.value
        message = t(R.string.demo_ended)
    }

    /** A local sample notification in demo mode; nothing is sent or received. */
    fun showDemoNotice(context: android.content.Context) {
        if (!demo) return
        val day = java.time.LocalDate.now().plusDays(8)
        CompanionAlerts.show(context, ch.fasrv.fanotes.schulnetz.SchulnetzChange(
            id = "${ch.fasrv.fanotes.schulnetz.DEMO_ID_PREFIX}notice-${System.currentTimeMillis()}",
            category = "exam",
            title = t(R.string.demo_sample_title),
            body = t(R.string.demo_sample_body),
            date = day.toString(),
        ))
    }
    /** Ends the first-run or replayed onboarding. A replay never changes accounts or connections. */
    fun finishOnboarding(openNotes: Boolean = false) {
        val replay = onboardingReplay
        graph.markOnboardingSeen()
        onboardingActive = false
        onboardingReplay = false
        if (!replay) continueLocally()
        if (openNotes && !notesAccount) {
            history = emptyList()
            route = CompanionRoute(page = Page.Auth)
        }
    }
    fun replayOnboarding() { onboardingReplay = true }
    fun chooseSnowfall(enabled: Boolean) { snowfall = enabled; graph.setSnowfall(enabled) }
    fun dismissNotifyTip() { notifyTipDismissed = true; graph.setNotifyTipDismissed() }
    fun onNotificationsAllowed() { graph.scope.launch { runCatching { graph.pullChangeDelta() } } }
    fun finishWelcome(connectSchool: Boolean, openNotes: Boolean) {
        continueLocally()
        pendingSchoolConnect = connectSchool
        if (openNotes) route = CompanionRoute(page = Page.Auth)
    }
    fun openPlanner(tasks: Boolean = false, date: LocalDate = LocalDate.now()) {
        selectNav(if (tasks) "tasks" else "planner"); day = date
    }
    fun openFolder(path: String) { noteFolder = path; reload() }
    /** Where a search hit should open: a 1-based page and the words to highlight. */
    var editorTarget by mutableStateOf<DocTarget?>(null)
    /** The mode ("ink") the next opened note starts in instead of reading; taken once by the editor screen. */
    var pendingEditorMode: String? = null
    var docStatus by mutableStateOf(DocSearchStatus())
    /** The vault file the file viewer shows (an image, audio, video or story folder). */
    var filePath by mutableStateOf<String?>(null)
    fun openFile(path: String) {
        filePath = path
        navigate(Page.File)
    }
    fun openNote(path: String, target: DocTarget? = null) {
        // Only a note has an editor. Media, other files and story folders have their own viewer and are never read as text.
        if (!isNotePath(path)) { openFile(path); return }
        val request = newEditorRequest()
        if (editor == null) { showNote(path, target); return }
        // Another note is still open (a new note that was slow to arrive): it is saved and let go first, so that the new
        // one, maybe the same file, is read only after that.
        val mode = pendingEditorMode.also { pendingEditorMode = null }
        viewModelScope.launch {
            editorSwitch.withLock {
                // Overtaken while it waited: whatever came later decides about the open note.
                if (request != editorRequest) return@withLock
                val current = editor
                val show = { pendingEditorMode = mode; showNote(path, target) }
                // A failed save keeps the open note on screen, with its message.
                if (current?.close(replaced = true) == false) { askToLeave(current, request, replaced = true, show); return@withLock }
                if (request == editorRequest) show()
                showKept(current)
            }
        }
    }
    /** One change of [editor] at a time: the open note is closed before anything takes its place. */
    private val editorSwitch = kotlinx.coroutines.sync.Mutex()
    /** The newest request to open or leave a note; an open that still waits for a save gives way to a later one. */
    private var editorRequest = 0
    private fun showNote(path: String, target: DocTarget?) {
        editorTarget = target
        editorPath = path
        editor = NoteEditorController(graph, viewModelScope, path, beforeParse = ::releaseListMemory)
        if (route.page != Page.Editor) navigate(Page.Editor)
    }
    /** Saves and closes the open note; the page leaves only once it is saved. The job ends when that is decided. */
    fun closeEditor(): kotlinx.coroutines.Job? {
        if (editor == null) return null
        val request = newEditorRequest()
        return viewModelScope.launch {
            editorSwitch.withLock {
                val current = editor ?: return@withLock
                val gone = { unsavedPath = null; back(); reload() }
                if (current.close()) { editor = null; editorPath = null; showKept(current); gone() }
                // Signed out, the page is only there to fix a note that holds up the sign-in: back leads there again.
                else if (!notesAccount) back()
                else askToLeave(current, request, replaced = false, gone)
            }
        }
    }

    /** A note was closed whose last work is in a recovery copy: the list has it at once, and the library says so. */
    private fun showKept(closed: NoteEditorController?) { if (closed?.leftACopy == true) recovery.refresh() }

    /** A note that cannot be saved is being left: the person is asked, and [proceed] goes where they wanted to. */
    class LeaveQuestion(val editor: NoteEditorController, val request: Int, val replaced: Boolean, val proceed: () -> Unit)
    var leaveQuestion by mutableStateOf<LeaveQuestion?>(null); private set

    /** A newer wish to go somewhere replaces the question about an older one. */
    private fun newEditorRequest(): Int { leaveQuestion = null; return ++editorRequest }

    /**
     * After a close that failed, under [editorSwitch]; the question itself waits outside it. Only asked when every edit
     * is in a complete recovery copy. Signed out, the page belongs to the sign-in, which has its own way (settleEdits).
     */
    private suspend fun askToLeave(current: NoteEditorController, request: Int, replaced: Boolean, proceed: () -> Unit) {
        if (!notesAccount || !current.canLeaveInRecovery()) return
        if (request == editorRequest && current === editor) leaveQuestion = LeaveQuestion(current, request, replaced, proceed)
    }

    fun stayInNote() {
        val question = leaveQuestion ?: return
        leaveQuestion = null
        question.editor.saveLater()
    }

    fun leaveNote(): kotlinx.coroutines.Job? {
        val question = leaveQuestion ?: return null
        leaveQuestion = null
        return viewModelScope.launch {
            editorSwitch.withLock {
                val current = question.editor
                if (editor !== current || question.request != editorRequest) return@withLock
                // The save may work by now: then the note closes as ever and no copy stays. Else the copy is judged anew.
                if (!current.close(question.replaced) && !current.leaveInRecovery()) return@withLock
                // At once: an editor that was let go must not be closed again.
                editor = null; editorPath = null
                recovery.refresh()
                if (question.request == editorRequest) question.proceed()
                // A newer wish waits for the mutex and goes its own way; only the empty page must not stay.
                else if (route.page == Page.Editor) back()
            }
        }
    }
    /** [said], and the name of a conflict copy the change kept first (FANOTE_FORMAT.md 11.6). */
    private fun withKeptCopy(said: String): String {
        val copy = graph.store.takeKeptCopies().lastOrNull() ?: return said
        return said.trimEnd('.') + ". " + t(R.string.kept_handwriting_copy, copy.substringAfterLast('/').substringBeforeLast('.'))
    }

    fun perform(success: String? = null, onSuccess: () -> Unit = {}, action: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                writes.lock()
                try { withContext(Dispatchers.IO) { action() } } finally { writes.unlock() }
                onSuccess()
                reload()
                if (success != null) message = withKeptCopy(success)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                reload()
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_save_again)
            }
        }
    }
    var message by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
    /** A sync runs (opening the app, a pull, a push): a quiet "Aktualisiere…", never a blocking loader. */
    var syncing by mutableStateOf(false)
    /** Consecutive offline sync attempts; one failure alone is not shown as offline. */
    val syncOffline = SyncOfflineTracker()
    /** When the last sync succeeded, for "Aktualisiert 14:32". */
    var lastSyncOk by mutableStateOf(graph.lastSyncOk.value)
    var backgroundRefresh by mutableStateOf(graph.backgroundRefresh())
    var email by mutableStateOf("")
    var password by mutableStateOf("")
    var snapshot by mutableStateOf(graph.snapshot.value)
    /** Sign-in state per connection id, for the connection list. */
    var connectionLinks by mutableStateOf<Map<String, SchulnetzLinkState>>(emptyMap())
    /** A disconnect the server has not confirmed yet, for the line under the school settings. */
    var disconnectNotice by mutableStateOf(DisconnectNotice.NONE)
    /** Bumps when the stored change history grew; the Updates page re-reads it. */
    var changeTick by mutableStateOf(0)
    /** The old and the new school while "keep your lists?" is open. */
    var listsQuestion by mutableStateOf<Pair<String, String>?>(null)
    /** The copies of lists that can be brought back, and whether there is anything to put away. */
    internal var listCopies by mutableStateOf<List<PutAwayCopy>>(emptyList())
        private set
    var hasLists by mutableStateOf(false)
        private set
    /** False until the cached school snapshot has been read and shown. */
    var schoolReady by mutableStateOf(false)
    /** Invented school data for app review; see CompanionGraph.demoActive(). */
    var demo by mutableStateOf(graph.demoActive())
    var link by mutableStateOf(graph.link.value)
    /** Every school connection and which one the app shows. */
    var connections by mutableStateOf(graph.connections.value)
    var tamCalendarLink by mutableStateOf("")
    /** The shown TAM connection keeps a saved password for signing in again by itself. */
    var tamPasswordSaved by mutableStateOf(false)
    var notes by mutableStateOf<List<VaultNode>>(emptyList())
    var noteFolder by mutableStateOf("")
    var writtenNotes by mutableStateOf(0)
    var tasks by mutableStateOf<List<HomeworkTask>>(emptyList())
    var calendar by mutableStateOf<CalendarDocument>(emptyCalendar())
    var hypothetical by mutableStateOf<List<HypotheticalGrade>>(emptyList())
    /** The school, or all together, whose lists are on screen. A form keeps the one it opened with and passes it back. */
    var listView by mutableStateOf(graph.schoolView())
        private set
    var gradeBook by mutableStateOf(GradeBook())
    var theme by mutableStateOf(graph.themeId())
    var baseUrl by mutableStateOf(graph.baseUrl())
    var settings by mutableStateOf(graph.notifySettings())
    var day by mutableStateOf(LocalDate.now())
    var editorPath by mutableStateOf<String?>(null)
    var debugHtml by mutableStateOf("")
    var highlightIds by mutableStateOf<Set<String>>(emptySet())
    var focusCourseId by mutableStateOf("")
    var unrevealedIds by mutableStateOf(graph.unrevealedGradeIds())
    var revealQueue by mutableStateOf<List<String>>(emptyList())
    var diagnosticOn by mutableStateOf(graph.diagnosticMode())
    var diagnosticScenario by mutableStateOf(ch.fasrv.fanotes.schulnetz.DiagnosticScenario.fromId(graph.diagnosticScenario()))
    var diagnosticTick by mutableStateOf(0)
    var diagnosticExport by mutableStateOf<String?>(null)

    // Pendelstrecken (see CommuteStore): routes and boards, the open route, the editor draft.
    var commute by mutableStateOf(CommuteUi())
    var commuteDetailId by mutableStateOf("")
    /** The connection the detail page shows (route id is [commuteDetailId]). */
    var commuteTrip by mutableStateOf(CommuteTripRef("", "", ""))
    var commuteDraft by mutableStateOf<Route?>(null)
    var commuteDraftNew by mutableStateOf(true)
    /** The route as the editor opened it: what differs from this was typed. */
    private var commuteDraftOpened: ch.fasrv.fanotes.commute.Route? = null
    /** Not null while it is asked whether the typed route may be dropped: what Discard then does. */
    var commuteLeave by mutableStateOf<(() -> Unit)?>(null)
        private set
    var commuteSaving by mutableStateOf(false)
    /** Counts the route editors opened: a save or delete that ends belongs to the one it was started in. */
    private var commuteEditor = 0
    /** The saves of the task and event forms, see [FormSave]. */
    internal val formSaves = mutableStateMapOf<String, FormSave>()
    /** Set by "Neu wählen" on a missing pinned connection: the editor opens its connection picker right away. */
    var commuteOpenPicker by mutableStateOf(false)
    /** The editor shown over the first-run onboarding (its step "Pendelstrecke hinzufügen"). */
    var onboardingCommute by mutableStateOf(false)

    fun hiddenGradeIds(): Set<String> = if (settings.guessGrades) unrevealedIds else emptySet()
    fun isUnrevealed(targetId: String): Boolean = targetId.isNotBlank() && targetId in hiddenGradeIds()
    fun refreshUnrevealed() { unrevealedIds = graph.unrevealedGradeIds() }
    fun openReveal(ids: Collection<String>) {
        val next = ids.filter { isUnrevealed(it) }.distinct()
        if (next.isNotEmpty()) revealQueue = next
    }
    fun revealGrade(targetId: String) {
        graph.revealGrade(targetId)
        unrevealedIds = graph.unrevealedGradeIds()
    }
    fun finishReveal() {
        revealQueue = revealQueue.drop(1)
    }
    fun dismissReveal() { revealQueue = emptyList() }

    init {
        viewModelScope.launch {
            graph.snapshot.collect { incoming ->
                // Overtaken by a newer one, for example of the school switched to.
                if (incoming !== graph.snapshot.value) return@collect
                val zone = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE
                val today = java.time.LocalDate.now(zone)
                val selected = day
                val cal = calendar
                val taskList = tasks
                val hiddenList = hidden
                val planned = plannedAbsences
                val built = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                    val days = ((0L..14L).map { today.plusDays(it) } + ch.fasrv.fanotes.schulnetz.schoolWeek(selected, true)).distinct()
                    runCatching { warmDerived(incoming, planned, today) }
                    agendaForDays(days, incoming, cal, taskList, hiddenList, zone)
                }
                snapshot = incoming
                rememberAgenda(incoming, cal, taskList, hiddenList, built)
                refreshUnrevealed()
                if (graph.snapshotReady.value && incoming === graph.snapshot.value) schoolReady = true
            }
        }
        viewModelScope.launch { graph.commute.loadCache(); graph.commute.state.collect { commute = it } }
        // Signed out or in another account: a route that was open belonged to the last one.
        viewModelScope.launch {
            var of = graph.engine.state.value.account?.accountId
            graph.engine.state.collect { state ->
                val now = state.account?.accountId
                if (of != null && now != of) { commuteDraft = null; commuteLeave = null; commuteDetailId = "" }
                of = now
            }
        }
        // Lessons the user does not attend go to the server so it does not plan trips around them.
        viewModelScope.launch {
            snapshotFlow { HiddenLabelsKey(snapshot, hidden, commute.routes.isNotEmpty()) }.collectLatest { key ->
                if (!key.hasRoutes || demo) return@collectLatest
                kotlinx.coroutines.delay(1_500)
                val labels = withContext(Dispatchers.Default) { commuteHiddenLabels(key.snapshot.events, key.hidden) }
                graph.commute.syncHiddenLabels(labels)
            }
        }
        viewModelScope.launch { graph.link.collect { link = it } }
        viewModelScope.launch { graph.connectionLinks.collect { connectionLinks = it } }
        viewModelScope.launch { graph.disconnectNotice.collect { disconnectNotice = it } }
        viewModelScope.launch { graph.syncing.collect { syncing = it } }
        viewModelScope.launch { graph.engine.state.collect { syncOffline.onStatus(it.status) } }
        viewModelScope.launch { graph.lastSyncOk.collect { lastSyncOk = it } }
        viewModelScope.launch { graph.connections.collect { connections = it } }
        // A switch or removal made without the screens. Dispatched, not at once: the graph is done with it by then.
        viewModelScope.launch(Dispatchers.Main) { graph.connections.collect { if (!graph.schoolView().sameSchools(listView)) { connections = it; reloadShownConnection() } } }
        // Settings or hidden grades changed in the browser and were taken over.
        viewModelScope.launch { graph.sharedChanges.collect { settings = graph.notifySettings(); unrevealedIds = graph.unrevealedGradeIds() } }
        viewModelScope.launch { graph.historyTick.collect { changeTick = it } }
        viewModelScope.launch { graph.listsQuestion.collect { listsQuestion = it } }
        // Put away or brought back: the screens read the lists again.
        viewModelScope.launch(Dispatchers.Main) { graph.listsChanged.drop(1).collect { reload(); refreshListCopies() } }
        viewModelScope.launch { graph.docSearch.status.collect { docStatus = it } }
        viewModelScope.launch { graph.snapshotReady.collect { ready -> if (ready && snapshot === graph.snapshot.value) schoolReady = true } }
        viewModelScope.launch {
            var previous = ""
            graph.engine.state.collect { state ->
                notesAccount = state.account != null
                if (state.account != null && onboardingActive && !onboardingReplay) { onboardingActive = false; graph.markOnboardingSeen() }
                val conflicts = state.conflicts.size
                val key = diagnosticSyncKey(state.status.name, state.conflicts.map { it.copyPath })
                if (key == previous) return@collect
                previous = key
                val name = state.status.name.lowercase()
                val result = when {
                    conflicts > 0 -> "conflict"
                    name == "error" -> "error"
                    name == "offline" -> "offline"
                    name == "paused" -> "paused"
                    name == "syncing" -> "ok"
                    else -> ""
                }
                if (result.isNotEmpty()) DiagnosticTrace.record("sync", "status", 0, result, "conflicts:$conflicts")
            }
        }
        if (graph.plannerHold() && notesAccount) offerUpload = true
        viewModelScope.launch { runCatching { graph.awaitBoot() }; accountChecked = true }
        viewModelScope.launch { graph.vaultChanges.collectLatest { kotlinx.coroutines.delay(200); reload() } }
        // Dispatched, never inside the constructor: a vault read that is done before this thread suspends would let the
        // first load go on right here and reach properties declared further down while they are still null (the load
        // then failed with a null MutableState and the start tab was never applied). Tablet parity (A-1).
        viewModelScope.launch(Dispatchers.Main) { reload() }
    }

    fun reload() {
        val generation = deskGeneration
        reloadJob?.cancel()
        reloadJob = viewModelScope.launch {
            try {
                val data = withContext(loadIo) {
                    val nextTree = graph.store.tree(includeFiles = true)
                    val folder = if (ch.fasrv.fanotes.vault.folderExists(nextTree, noteFolder)) noteFolder else ""
                    Reloaded(nextTree, folder, ch.fasrv.fanotes.vault.folderChildren(nextTree, folder).filter { it.path !in CompanionGraph.MANAGED_NOTE_PATHS },
                        runCatching { graph.homework().tasks }, runCatching { graph.calendar() }, graph.schoolLists(), graph.writtenNoteCount(), graph.deskPrefs())
                }
                tree = data.tree; noteFolder = data.folder; notes = data.notes
                data.tasks.getOrNull()?.let { tasks = it }; data.calendar.getOrNull()?.let { calendar = it }
                showLists(data.lists); writtenNotes = data.count
                if (generation == deskGeneration && deskPending == 0) {
                    desk = data.desk
                    if (!startTabApplied && history.isEmpty() && highlightIds.isEmpty() && route.page == null && route.destination == Destination.Today) {
                        startTabApplied = true
                        var start = startTabId(data.desk.startTab)
                        if (graph.engine.state.value.account == null && start == "notes") start = "today"
                        val placement = navPlacement(start)
                        plannerTasks = placement.plannerTasks
                        route = placement.route
                    }
                }
                loadError = listOfNotNull(data.tasks.exceptionOrNull()?.message?.let(::shownText), data.calendar.exceptionOrNull()?.message?.let(::shownText)).joinToString("\n").ifBlank { null }
                warmAgenda()
                // A library reload: a pass only when the vault changed (the change hooks track that).
                if (notesAccount) graph.docSearch.request(force = false)
                val paths = flattenNotes(tree).map { it.path }.toSet()
                searchCache.snapshot().keys.filterNot { it in paths }.forEach { searchCache.remove(it) }
                previewCache.snapshot().keys.filterNot { it in paths }.forEach { previewCache.remove(it) }
                // Any file of the name can change whose the handwriting beside a PDF is, and the PDF keeps its date.
                val beside = ch.fasrv.fanotes.vault.pdfsBesideNotes(paths)
                for (pdf in beside + pdfsBeside) { previewCache.remove(pdf); searchCache.remove(pdf) }
                pdfsBeside = beside
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                loadError = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_read_library) }
            finally { loading = false }
        }
    }

    private data class Reloaded(val tree: List<VaultNode>, val folder: String, val notes: List<VaultNode>, val tasks: Result<List<HomeworkTask>>,
        val calendar: Result<CalendarDocument>, val lists: SchoolLists, val count: Int, val desk: DeskPrefs)

    private fun showLists(lists: SchoolLists) {
        listView = lists.view
        hypothetical = lists.hypothetical; gradeBook = lists.gradeBook; hidden = lists.hidden; colors = lists.colors; plannedAbsences = lists.planned
    }

    /** The PDFs that had a note of their name at the last look (see [reload]). */
    private var pdfsBeside = emptySet<String>()

    suspend fun loadPreview(node: VaultNode): NotePreview = withContext(previewDispatcher) {
        val hit = previewCache.get(node.path)
        if (hit != null && hit.first == node.modifiedAt) return@withContext hit.second
        // Only a note has text and handwriting; a media file or a story is never decoded as a note.
        if (!node.kind.isNote) return@withContext NotePreview("", newInkDocument(node.name, "blank", ""))
        var waits = false
        // A big note is never parsed for a thumbnail: only its text head is read and the row shows a placeholder.
        val limit = previewParseLimit(graph.store.readLimit())
        try {
            val note = graph.store.peekNote(node.path, limit)
            waits = note.inkHeld == ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING
            if (note.inkTooLarge) {
                graph.schulnetzLog.info("notes preview skipped for size id=${shortHash(node.path)} bytes=${graph.store.inkFileBytes(node.path)} previewLimit=$limit ${heapSummary()}")
                NotePreview(noteExcerpt(note.markdown, note.title), newInkDocument(note.title, "blank", ""), largeInk = true)
            } else NotePreview(noteExcerpt(note.markdown, note.title), reduceForThumbnail(note.document))
        } catch (_: OutOfMemoryError) {
            previewCache.evictAll()
            graph.schulnetzLog.info("notes preview out of memory id=${shortHash(node.path)} ${heapSummary()}")
            NotePreview("", newInkDocument(node.name, "blank", ""), largeInk = true)
            // A PDF that waits for a file of its name is asked again: its own date does not change when that comes.
        }.also { if (!waits) previewCache.put(node.path, node.modifiedAt to it) }
    }
    suspend fun findNotes(query: String): List<NoteResult> = withContext(Dispatchers.IO) {
        flattenNotes(tree).mapNotNull { node ->
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            val cached = searchCache.get(node.path)
            val body = if (cached?.first == node.modifiedAt) cached.second else {
                // One unreadable or oversized note must not end the whole search.
                val note = try { graph.store.peekNote(node.path) } catch (_: Exception) { return@mapNotNull null } catch (_: OutOfMemoryError) { return@mapNotNull null }
                searchableNoteText(note.markdown, note.document.extras.string("searchTranscript").orEmpty()).also { if (note.inkHeld != ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING) searchCache.put(node.path, node.modifiedAt to it) }
            }
            if (node.name.contains(query, true) || body.contains(query, true)) {
                val index = body.indexOf(query, ignoreCase = true).coerceAtLeast(0)
                NoteResult(node, plainPreview(body.substring((index - 30).coerceAtLeast(0))))
            } else null
        }.take(200)
    }

    /** How long a sign-in waits for edits to be saved before it gives up. */
    internal var settleMs = 10_000L
    /** A note or text file that cannot be saved and has no complete recovery copy: a sign-in waits for it. */
    var unsavedPath by mutableStateOf<String?>(null)
    /** Text pages that are gone with their text neither saved nor kept, by path: opening the file shows them again. */
    private val unsavedTexts = mutableMapOf<String, TextFileController>()

    /**
     * Writes everything edited so far. A sign-in may bring another account onto this phone, and an edit still waiting
     * then would be written, and uploaded, as that account's. False when something is not saved within [settleMs]; the
     * saving goes on, and nothing is lost.
     */
    private suspend fun settleEdits(): Boolean {
        unsavedPath = null
        var note: NoteEditorController? = null
        var files = emptyList<TextFileController>()
        val saving = viewModelScope.async {
            editorSwitch.withLock {
                val open = editor ?: return@withLock
                if (open.close(replaced = true)) { leaveEditor(); showKept(open) } else note = open
            }
            files = graph.openTextFiles.toList().filterNot { it.save() }
            // One that is on disk after all lets its file go; one that is not is held until it is.
            unsavedTexts.values.filter { it !in files }.forEach { it.close(); unsavedTexts.remove(it.path) }
            files.forEach { unsavedTexts[it.path] = it }
            writes.withLock {}
        }
        if (withTimeoutOrNull(settleMs) { saving.await() } == null) return stillSaving()
        // Failed, not slow: it may stay behind its recovery copy. Without a complete one the sign-in waits.
        note?.let { stuck ->
            editorSwitch.withLock {
                if (editor !== stuck || !stuck.saveFailed) return stillSaving()
                if (!stuck.leaveInRecovery()) return cannotSave(stuck.path)
                val path = stuck.path
                leaveEditor()
                letGo += LetGo(path, kept = { graph.notices.tryEmit(t(R.string.sign_in_note_kept, path.substringAfterLast('/'))) }) {
                    // Another note opened meanwhile stays; this one's edits are in its recovery copy.
                    if (editor == null) { stuck.takeBack(); editor = stuck; editorPath = path }
                }
            }
        }
        var stuckAt: String? = null
        for (file in files) {
            if (!file.leaveInRecovery()) { stuckAt = stuckAt ?: file.path; continue }
            unsavedTexts.remove(file.path)
            letGo += LetGo(file.path) { file.takeBack(); unsavedTexts[file.path] = file }
        }
        return stuckAt?.let(::cannotSave) ?: true
    }

    /** What a sign-in let go unsaved: told once it has happened, put back when it does not. */
    private class LetGo(val path: String, val kept: () -> Unit = {}, val putBack: () -> Unit)
    private val letGo = mutableListOf<LetGo>()

    /** The password was wrong or the server not reached: what made way for the sign-in is open again. */
    private fun putBack() {
        if (letGo.isEmpty()) return
        letGo.forEach { it.putBack() }
        if (unsavedPath == null) unsavedPath = letGo.first().path
        letGo.clear()
    }

    private fun leaveEditor() {
        editor = null; editorPath = null
        history = history.filterNot { it.page == Page.Editor }
        if (route.page == Page.Editor) back()
    }

    private fun stillSaving(): Boolean {
        message = t(R.string.sign_in_still_saving)
        return false
    }

    private fun cannotSave(path: String): Boolean {
        unsavedPath = path
        message = t(R.string.sign_in_unsaved, path.substringAfterLast('/'))
        return false
    }

    /** Opens what keeps the sign-in waiting. */
    fun openUnsaved() {
        val path = unsavedPath ?: return
        if (editor?.path == path) navigate(Page.Editor) else openFile(path)
    }

    internal fun takeUnsaved(path: String): TextFileController? = unsavedTexts.remove(path)?.takeIf { it in graph.openTextFiles }

    fun login(register: Boolean) {
        if (email.isBlank() || password.isBlank()) {
            message = t(R.string.enter_email_password)
            return
        }
        if (!register && isPreviewLogin(email, password)) {
            openPreview()
            return
        }
        busy = true
        viewModelScope.launch {
            val before = graph.engine.state.value.account?.accountId
            try {
                if (!settleEdits()) return@launch
                if (demo) stopDemo()
                val offer = withContext(Dispatchers.IO) { graph.armPlannerHold() }
                if (register) graph.engine.register(email.trim(), password) else graph.engine.login(email.trim(), password)
                letGo.forEach { it.kept() }
                letGo.clear()
                graph.engine.syncNow("phone")
                runCatching { graph.refreshSchulnetz("fa-notes-login") }
                continueLocally()
                offerUpload = offer
                password = ""
                reload()
                message = null
                if (route.page == Page.Auth) back()
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.sign_in_failed)
            } finally {
                // Never into another account: what was let go goes back only while the identity is the one it was.
                if (graph.engine.state.value.account?.accountId == before) putBack()
                else {
                    // The account was taken and something after it failed: what was let go stays so, and is said.
                    letGo.forEach { it.kept() }
                    letGo.clear()
                }
                busy = false
            }
        }
    }

    /** The notes on this phone were synced with another account; the user takes them over into the one signed in now. */
    fun adoptForeignVault() {
        busy = true
        viewModelScope.launch {
            try {
                graph.engine.adoptForeignVault()
                reload()
                message = syncDescription(graph.engine.state.value.status)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.sync_failed_local)
            } finally {
                busy = false
            }
        }
    }

    /** "Sync now" in a note whose handwriting has not arrived: one sync, then the note opens again. */
    fun syncThenReopen(editor: NoteEditorController) {
        busy = true
        viewModelScope.launch {
            try {
                graph.engine.syncNow("phone")
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_refresh_school)
            } finally {
                busy = false
                editor.load()
            }
        }
    }

    fun sync() {
        busy = true
        viewModelScope.launch {
            try {
                graph.engine.syncNow("phone")
                graph.refreshSchulnetz("sync-button")
                reload()
                message = syncDescription(graph.engine.state.value.status)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.sync_failed_local)
            } finally {
                busy = false
            }
        }
    }

    fun logout() {
        viewModelScope.launch {
            runCatching { graph.detachKeepingSchool() }
            runCatching { graph.engine.logout() }
            // Indexed text belongs to the account that could read it.
            runCatching { graph.docSearch.forgetAll() }
            runCatching { graph.refreshSchulnetz("fa-notes-logout") }
            if (route.destination == Destination.Notes || route.page == Page.Editor || route.page == Page.File || route.page == Page.Trash || route.page == Page.Recovery || route.page == Page.Profile || route.page == Page.DocSearch) {
                history = emptyList()
                route = CompanionRoute(Destination.Today)
            }
            notesAccount = false
            message = null
        }
    }

    /** Deletes the FaNotes account and its server data (password-confirmed). Local files stay on the device. */
    fun deleteNotesAccount(password: String) {
        if (busy || password.isBlank()) return
        busy = true
        viewModelScope.launch {
            try {
                graph.engine.deleteAccount(password)
                runCatching { graph.docSearch.forgetAll() }
                withContext(Dispatchers.IO) { graph.forgetSchoolOfDeletedAccount() }
                if (route.destination == Destination.Notes || route.page == Page.Editor || route.page == Page.File || route.page == Page.Trash || route.page == Page.Recovery || route.page == Page.Profile || route.page == Page.DocSearch) {
                    history = emptyList()
                    route = CompanionRoute(Destination.Today)
                }
                notesAccount = false
                message = t(R.string.fanotes_account_deleted)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = ch.fasrv.fanotes.desk.userVisibleFailure(error, t(R.string.could_not_delete_account)) ?: t(R.string.could_not_delete_account)
            } finally { busy = false }
        }
    }

    fun acceptUpload() {
        offerUpload = false
        graph.releasePlannerHold()
        sync()
    }

    fun declineUpload() { offerUpload = false }

    /** Cold start and every return to the foreground: cached data is on screen; sync behind it (debounced). */
    // Account statistics: the open note's time on screen, booked on every note change and every two minutes.
    private var accountNotePath: String? = null
    private var accountDwellFromMs = 0L
    private var accountTicker: Job? = null
    /** Statistik: only this phone instead of every device of the account. */
    var statsThisDevice by mutableStateOf(false)

    init {
        viewModelScope.launch { snapshotFlow { editorPath }.distinctUntilChanged().collect { accountNoteChanged(it) } }
    }

    private fun bookAccountDwell(now: Long = System.currentTimeMillis()) {
        val path = accountNotePath ?: return
        val from = accountDwellFromMs
        accountDwellFromMs = if (from > 0L) now else 0L
        if (from <= 0L) return
        val elapsed = (now - from).coerceIn(0L, 4 * 60 * 60_000L)
        if (elapsed > 0) graph.accountStats.record(ch.fasrv.fanotes.desk.AccountActivity(path, dwellMs = elapsed))
    }

    private fun accountNoteChanged(path: String?) {
        val now = System.currentTimeMillis()
        bookAccountDwell(now)
        accountNotePath = path
        accountDwellFromMs = if (path != null && accountTicker?.isActive == true) now else 0L
        if (path != null) graph.accountStats.record(ch.fasrv.fanotes.desk.AccountActivity(path, opened = true))
    }

    /** The app is in front: the open note's time counts. */
    fun resumeAccountStats() {
        if (accountNotePath != null) accountDwellFromMs = System.currentTimeMillis()
        accountTicker?.cancel()
        accountTicker = viewModelScope.launch {
            while (true) {
                delay(120_000)
                bookAccountDwell()
                if (graph.accountStats.hasPending()) graph.scope.launch { graph.accountStats.flush() }
            }
        }
    }

    /** The app went to the background: the time so far is booked and written. */
    fun pauseAccountStats() {
        bookAccountDwell()
        accountDwellFromMs = 0L
        accountTicker?.cancel()
        accountTicker = null
        if (graph.accountStats.hasPending()) graph.scope.launch { graph.accountStats.flush() }
    }

    /** The study time of the FaNotes notes, summed over the account's devices (or this phone only). */
    suspend fun accountTotals(thisDevice: Boolean): ch.fasrv.fanotes.desk.AccountTotals = withContext(Dispatchers.IO) {
        bookAccountDwell()
        graph.accountStats.totals(thisDevice) { graph.vault.exists(it) }
    }

    fun onForeground() {
        if (demo) return
        // The app's process scope: leaving the app right away does not cancel a sync half way.
        graph.scope.launch { runCatching { graph.syncOnForeground("resume") } }
        refreshMensa()
        refreshCommute()
    }

    /**
     * Brings the commute boards up to date: on opening and returning to the app (when older than 30 s), on
     * pull-to-refresh, on a commute push and from the Heute timer. Nothing runs without a school link or saved routes,
     * so an install that never uses Pendelstrecken never talks to the commute endpoints.
     */
    fun refreshCommute(force: Boolean = false, withRoutes: Boolean = false) {
        if (demo) return
        if (!commute.loaded && !commute.moving && !commute.failed && !link.linked && !force) return
        graph.scope.launch { graph.commute.refresh(force = force, withRoutes = withRoutes) }
    }

    fun openCommuteDetail(routeId: String) {
        commuteDetailId = routeId
        navigate(Page.CommuteDetail)
    }

    /** Opens the connection detail of [trip] on [routeId]. */
    fun openCommuteTrip(routeId: String, trip: Trip) {
        commuteDetailId = routeId
        commuteTrip = CommuteTripRef(routeId, trip.id, trip.plannedDeparture)
        navigate(Page.CommuteTrip)
    }

    /** From the connection detail to the route's connection list, replacing the detail so Back does not return to it. */
    fun showCommuteRoute(routeId: String) {
        commuteDetailId = routeId
        if (route.page == Page.CommuteTrip && history.lastOrNull()?.page == Page.CommuteDetail) { back(); return }
        navMove = NavMove.Forward
        route = route.copy(page = Page.CommuteDetail)
    }

    private fun routeTyped() = commuteDraft != null && commuteDraft != commuteDraftOpened

    /**
     * Going elsewhere would throw a typed route away: asks first, and [leave] runs on Discard. While the route is being
     * saved the question waits, and [leave] runs when that went through (see [closeRouteEditor]).
     */
    private fun askBeforeDroppingRoute(leave: () -> Unit): Boolean {
        if (!routeTyped() || (!onboardingCommute && route.page != Page.CommuteEdit && history.none { it.page == Page.CommuteEdit })) return false
        commuteLeave = leave
        return true
    }

    fun keepRoute() { commuteLeave = null }

    fun discardRoute() {
        val leave = commuteLeave ?: return
        commuteLeave = null
        commuteDraftOpened = commuteDraft
        // The editor of the first-run screens is a dialog over everything: it goes first.
        if (onboardingCommute) { onboardingCommute = false; commuteDraft = null }
        leave()
        // A notice that only switches the school leads nowhere else: the discarded editor still closes.
        if (route.page == Page.CommuteEdit) back()
    }

    /** Back or the X of the route editor in the first-run screens. */
    fun closeOnboardingRoute() {
        if (routeTyped()) { if (!commuteSaving) commuteLeave = ::closeOnboardingRoute; return }
        onboardingCommute = false
        commuteDraft = null
    }

    /** The school and account the open route draft was made for. */
    private var commuteDraftOwner = graph.commuteOwner()

    /** Opens the editor for [routeId], or for a new route. */
    fun editCommuteRoute(routeId: String?, openPicker: Boolean = false) {
        commuteOpenPicker = openPicker
        val existing = routeId?.let { id -> commute.routes.firstOrNull { it.id == id } }
        commuteDraftNew = existing == null
        commuteDraftOwner = graph.commuteOwner()
        // A new route shows both ways from now: typing the two stops is all it needs.
        commuteDraft = existing ?: newCommuteRoute()
        commuteDraftOpened = commuteDraft
        commuteLeave = null
        commuteEditor++
        if (!onboardingCommute) navigate(Page.CommuteEdit)
    }

    fun saveCommuteDraft() {
        val draft = commuteDraft ?: return
        if (commuteSaving) return
        val change = { routes: List<Route> -> if (routes.any { it.id == draft.id }) routes.map { if (it.id == draft.id) draft else it } else routes + draft }
        val editor = commuteEditor
        commuteLeave = null
        saveCommuteRoutes(change, owner = commuteDraftOwner, onDone = { closeRouteEditor(editor) { commuteDetailId = draft.id } })
    }

    fun deleteCommuteRoute(id: String) {
        // Deleted from the open editor: it belongs to the school the editor was opened for.
        val editor = commuteEditor
        commuteLeave = null
        saveCommuteRoutes({ routes -> routes.filterNot { it.id == id } }, owner = commuteDraftOwner, onDone = {
            closeRouteEditor(editor)
            if (route.page == Page.CommuteDetail && commuteDetailId == id) { commuteDetailId = ""; back() }
        })
    }

    /**
     * A save or delete went through: closes the editor it was started in, if that one is still open, and never goes a
     * page more. Where one wanted to go meanwhile (a tapped notification) is followed now.
     */
    private fun closeRouteEditor(editor: Int, beforeBack: () -> Unit = {}) {
        if (editor != commuteEditor || commuteDraft == null) return
        val leave = commuteLeave
        commuteLeave = null
        commuteDraft = null
        if (onboardingCommute) onboardingCommute = false else if (route.page == Page.CommuteEdit) { beforeBack(); back() }
        leave?.invoke()
    }

    fun moveCommuteRoute(id: String, delta: Int) {
        val index = commute.routes.indexOfFirst { it.id == id }
        if (index < 0) return
        saveCommuteRoutes({ routes -> routes.indexOfFirst { it.id == id }.let { at -> if (at < 0) routes else movedItem(routes, at, at + delta) } })
    }

    fun setCommuteThreshold(minutes: Int) = saveCommuteRoutes({ it }, threshold = minutes)

    private fun saveCommuteRoutes(change: (List<Route>) -> List<Route>, threshold: Int? = null, owner: Pair<String, String?> = graph.commuteOwner(), onDone: () -> Unit = {}) {
        if (demo) { message = t(R.string.commute_demo); return }
        commuteSaving = true
        viewModelScope.launch {
            val result = graph.commute.edit(change, threshold) { graph.stillCommuteOwner(owner) }
            commuteSaving = false
            if (result.isSuccess) {
                // Nobody waits for the boards of a stored route: they load on their own.
                graph.scope.launch { graph.commute.refresh(force = true) }
                onDone()
            }
            else message = result.exceptionOrNull()?.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.commute_save_failed)
        }
    }

    /** Shows the cached Mensa menu and refreshes it when it is a few hours old. Does nothing while the card is off. */
    fun refreshMensa(force: Boolean = false) {
        if (demo || !desk.showMensa) return
        // One request at a time: a second call while one runs (a timer tick, a pull) joins it.
        if (mensaRefreshing) return
        mensaRefreshing = true
        viewModelScope.launch {
            val feed = try { withContext(Dispatchers.IO) { runCatching { graph.mensaStore.refresh(force) }.getOrNull() } } finally { mensaRefreshing = false }
            if (feed != null) mensa = feed
        }
    }

    /** Pull-to-refresh: the server's copy and the shown connection's own Schulnetz read, without a blocking loader. */
    fun pullRefresh() {
        if (demo) { graph.showDemo(); return }
        viewModelScope.launch {
            refreshCommute(force = true, withRoutes = true)
            refreshMensa(force = true)
            val ok = runCatching { graph.syncOnForeground("pull", force = true) }.getOrDefault(false)
            if (!ok) message = t(R.string.could_not_refresh_school)
        }
    }

    fun chooseBackgroundRefresh(mode: ch.fasrv.fanotes.schulnetz.BackgroundMode) {
        graph.setBackgroundRefresh(mode)
        backgroundRefresh = mode
    }

    fun refreshSchool() {
        if (demo) { graph.showDemo(); message = t(R.string.demo_refreshed); return }
        busy = true
        viewModelScope.launch {
            try {
                // The refresh button reads the connection the app shows.
                graph.refreshShown("settings")
                message = t(R.string.school_data_refreshed)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_refresh_school)
            } finally { busy = false }
        }
    }

    fun deleteKantiData() {
        if (demo) { stopDemo(); return }
        if (busy || notesAccount) return
        busy = true
        viewModelScope.launch {
            try {
                graph.deleteKantiData()
                snapshot = graph.snapshot.value
                link = graph.link.value
                message = t(R.string.kanti_data_deleted)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_delete_kanti)
            } finally { busy = false }
        }
    }

    fun requestVisibleLogin(caller: String) {
        graph.trail.action("connect")
        if (busy) return
        if (demo) stopDemo()
        // Shown together, a sign-in from any screen but the settings page is for the school that asks for it.
        val asking = graph.sessionToSignIn()
        if (caller != "connections" && asking.id != graph.current().id) { reloginConnection(asking.id); return }
        if (shownProvider == SchoolProvider.TAM) {
            val root = tamSchoolRoot(baseUrl)
            if (root == null) { message = t(R.string.tam_address_unsupported); return }
            baseUrl = root
            busy = true
            viewModelScope.launch {
                try { reportFailure({ message = t(R.string.could_not_open_signin) }) { graph.runVisibleLogin(caller, graph.current(), root) } }
                // The old address again when no sign-in at the typed one followed.
                finally { baseUrl = graph.baseUrl(); busy = false }
            }
            return
        }
        val base = normalizeSchoolBase(baseUrl)
        if (base == null) { message = t(R.string.school_address_unsupported); return }
        if (!usesWebsiteSession(base)) { message = t(R.string.web_signin_unavailable); return }
        baseUrl = base
        busy = true
        viewModelScope.launch {
            try { graph.runVisibleLogin(caller, graph.current(), base) }
            catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = t(R.string.could_not_open_signin)
            } finally { baseUrl = graph.baseUrl(); busy = false }
        }
    }

    /** The provider of the connection the app shows (Schulnetz while nothing is connected). */
    val shownProvider: SchoolProvider get() = connections.active?.provider ?: SchoolProvider.SCHULNETZ

    /** True while all connections are shown as one timetable, one grade list and one widget. */
    val showsAll: Boolean get() = connections.showsAll && !demo

    /** The state of the one connection the settings page is about, also while all are shown together. */
    val activeLink: SchulnetzLinkState get() = if (showsAll) connections.active?.id?.let { connectionLinks[it] } ?: link else link

    /** Course key to school name while several schools are shown; empty otherwise. */
    fun schoolOfCourse(courseId: String): String = if (showsAll) graph.schoolOfCourse(courseId) else ""

    /**
     * The grade lists of the Noten page: one per school with its own average and promotion rule, or one over all schools
     * when the user counts them together (then without a rule, because each school decides for itself).
     */
    fun gradeGroups(courses: List<CourseSummary>): List<GradeGroup> =
        if (showsAll && connections.mergesGrades) listOf(GradeGroup("", courses, null)) else schoolGroups(courses)

    /** Always by school, also when the average is one. */
    fun schoolGroups(courses: List<CourseSummary>): List<GradeGroup> =
        if (!showsAll) listOf(GradeGroup("", courses, shownRule))
        else graph.bySchool(courses) { it.courseId }.map { GradeGroup(it.label, it.items, connections.bySlot(it.slot)?.promotionRule() ?: PromotionRule.POINTS, key = "slot:${it.slot}") }

    /** The promotion rule of the one shown school. */
    val shownRule: PromotionRule get() = if (demo) PromotionRule.POINTS else connections.active?.promotionRule() ?: PromotionRule.POINTS

    fun ruleOfCourse(courseId: String): PromotionRule = if (showsAll) graph.promotionRuleOfCourse(courseId) else shownRule

    /** Pluspunkte of a course are shown only where the school's promotion counts them. */
    fun showsPlus(courseId: String): Boolean = desk.showPluspunkte && ruleOfCourse(courseId).countsPoints

    fun choosePromotionRule(id: String, rule: PromotionRule) { graph.setPromotionRule(id, rule); connections = graph.connections.value }
    fun chooseOneAverage(on: Boolean) { graph.setOneAverage(on); connections = graph.connections.value }

    fun showAllConnections() {
        if (connections.showsAll || connections.connections.size < 2) return
        graph.showAllConnections()
        connections = graph.connections.value
        reloadShownConnection()
        message = t(R.string.connections_shown_together)
    }

    /** Re-reads everything that belongs to the shown connection after a switch or removal. */
    private fun reloadShownConnection() {
        // What is on screen belongs to the school just left: none of it is shown, or edited, as the next one's.
        showLists(runCatching { graph.schoolLists() }.getOrElse { SchoolLists(graph.schoolView()) })
        revealQueue = emptyList()
        snapshot = graph.snapshot.value
        baseUrl = graph.baseUrl()
        settings = graph.notifySettings()
        unrevealedIds = graph.unrevealedGradeIds()
        tamCalendarLink = if (shownProvider == SchoolProvider.TAM) graph.current().tamCalendarUrl() else ""
        tamPasswordSaved = shownProvider == SchoolProvider.TAM && graph.current().tamPasswordSaved()
        reload()
    }

    fun showConnection(id: String) {
        if (connections.active?.id == id && !connections.showsAll) return
        graph.activateConnection(id)
        connections = graph.connections.value
        reloadShownConnection()
        connections.active?.let { message = t(R.string.connection_switched, it.label) }
    }

    fun renameConnection(id: String, label: String) {
        graph.renameConnection(id, label)
        connections = graph.connections.value
    }

    /**
     * Onboarding: signs in at the school chosen there (AKSA by default, or one entered by address). The first
     * Schulnetz school signs in like before; a TAM school is added as the first connection. With a school already
     * listed, it is that school's sign-in again.
     */
    fun connectSchool(provider: SchoolProvider, address: String) {
        continueLocally()
        if (connections.connections.isNotEmpty()) { requestVisibleLogin("onboarding"); return }
        if (provider == SchoolProvider.TAM) { addConnection(SchoolProvider.TAM, address); return }
        val base = normalizeSchoolBase(address)?.takeIf { usesWebsiteSession(it) }
        if (base == null) { message = t(R.string.school_address_unsupported); return }
        baseUrl = base
        requestVisibleLogin("onboarding")
    }

    /** Adds a Schulnetz or TAM connection: its own sign-in, listed once that worked. */
    fun addConnection(provider: SchoolProvider, address: String) {
        graph.trail.action("add-connection")
        if (busy) return
        if (connections.connections.size >= MAX_CONNECTIONS) { message = t(R.string.connection_limit_reached, MAX_CONNECTIONS); return }
        val base = when (provider) {
            SchoolProvider.TAM -> tamSchoolRoot(address)
            SchoolProvider.SCHULNETZ -> normalizeSchoolBase(address)?.takeIf { usesWebsiteSession(it) }
        }
        if (base == null) { message = if (provider == SchoolProvider.TAM) t(R.string.tam_address_unsupported) else t(R.string.school_address_unsupported); return }
        val slotFree = connections.bySlot(PRIMARY_SLOT) == null
        if (!slotFree && !SchoolCookies.profilesSupported()) { message = t(R.string.connection_needs_profiles); return }
        if (demo) stopDemo()
        busy = true
        viewModelScope.launch {
            try {
                val session = graph.beginConnection(provider, base)
                graph.runVisibleLogin("add-connection", session)
                connections = graph.connections.value
                reloadShownConnection()
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = t(R.string.could_not_open_signin)
            } finally { busy = false }
        }
    }

    /** Signs a listed connection in again (its own cookie jar and page session). */
    fun reloginConnection(id: String) {
        val session = graph.sessionById(id) ?: return
        if (busy) return
        if (demo) stopDemo()
        busy = true
        viewModelScope.launch {
            try { graph.runVisibleLogin("relogin", session) }
            catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = t(R.string.could_not_open_signin)
            } finally { busy = false }
        }
    }

    fun refreshListCopies() {
        viewModelScope.launch {
            val (copies, any) = withContext(Dispatchers.IO) { graph.putAwayLists() to graph.hasLists() }
            listCopies = copies
            hasLists = any
        }
    }

    fun keepLists() = graph.keepLists()

    fun putListsAway(onlySeen: Boolean) {
        listsQuestion = null
        viewModelScope.launch {
            if (!graph.putListsAway(onlySeen)) message = t(R.string.lists_put_away_failed)
            refreshListCopies()
        }
    }

    fun bringBackLists(path: String) {
        viewModelScope.launch {
            if (!graph.bringBackLists(path)) message = t(R.string.lists_bring_back_failed)
            refreshListCopies()
        }
    }

    fun removeConnection(id: String, history: UnlinkHistory) {
        if (busy) return
        busy = true
        viewModelScope.launch {
            try {
                val removed = reportFailure({ message = t(R.string.could_not_remove_connection) }) { graph.removeConnection(id, history) }
                connections = graph.connections.value
                reloadShownConnection()
                if (removed) message = t(if (graph.disconnectWaits()) R.string.connection_removed_waiting else R.string.connection_removed)
            } finally { busy = false }
        }
    }

    /** Kanti+ im Browser: the code being approved and what the server said about its browser. */
    data class WebPairPrompt(val code: String, val info: ch.fasrv.fanotes.schulnetz.WebPairInfo)
    var webPairPrompt by mutableStateOf<WebPairPrompt?>(null)
    /** Browsers per connection id, as far as the server answered. */
    var webBrowsers by mutableStateOf<Map<String, List<ch.fasrv.fanotes.schulnetz.WebBrowserSession>>>(emptyMap())

    /** True when some connection can be shared with a browser. */
    val webAccessAvailable: Boolean get() = !demo && connections.connections.isNotEmpty()

    /** True while a pairing request is out; the screens show a progress row. */
    var webPairWorking by mutableStateOf(false)
        private set

    /** Runs one pairing step off the main thread with progress and a readable error. */
    private fun webPairStep(step: suspend () -> Unit) {
        busy = true
        webPairWorking = true
        viewModelScope.launch {
            try {
                step()
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = webPairMessage(error)
            } finally {
                busy = false
                webPairWorking = false
            }
        }
    }

    fun lookupWebPair(raw: String) {
        val code = ch.fasrv.fanotes.schulnetz.normalizePairCode(raw)
        if (code == null) { message = t(R.string.web_pair_code_invalid); return }
        if (busy) { message = t(R.string.web_pair_busy); return }
        if (!webAccessAvailable) { message = t(R.string.web_pair_unavailable); return }
        webPairStep { webPairPrompt = WebPairPrompt(code, graph.webPairInfo(code)) }
    }

    fun approveWebPair(connectionIds: List<String>) {
        val prompt = webPairPrompt ?: return
        if (busy || connectionIds.isEmpty()) return
        webPairStep {
            graph.approveWebPair(prompt.code, connectionIds)
            webPairPrompt = null
            message = t(R.string.web_pair_done)
            webBrowsers = graph.webBrowsers()
        }
    }

    fun dismissWebPair() { webPairPrompt = null }

    /** The app-shows-a-code direction: choosing connections, then the offered code. */
    var webOfferChoosing by mutableStateOf(false)
    var webPairOffer by mutableStateOf<ch.fasrv.fanotes.schulnetz.WebPairOffer?>(null)

    fun startWebOffer() {
        if (busy) { message = t(R.string.web_pair_busy); return }
        if (!webAccessAvailable) { message = t(R.string.web_pair_unavailable); return }
        webOfferChoosing = true
    }

    fun dismissWebOfferChooser() { webOfferChoosing = false }
    fun dismissWebOffer() { webPairOffer = null }

    fun offerWebPair(connectionIds: List<String>) {
        if (busy || connectionIds.isEmpty()) return
        webPairStep {
            webPairOffer = graph.offerWebPair(connectionIds)
            webOfferChoosing = false
            webBrowsers = graph.webBrowsers()
        }
    }

    fun loadWebBrowsers() {
        if (!webAccessAvailable) { webBrowsers = emptyMap(); return }
        viewModelScope.launch {
            webBrowsers = runCatching { graph.webBrowsers() }.getOrDefault(emptyMap())
        }
    }

    fun revokeWebBrowser(connectionId: String, sessionId: String) {
        if (busy) return
        busy = true
        viewModelScope.launch {
            try {
                graph.revokeWebBrowser(connectionId, sessionId)
                message = t(R.string.web_browser_removed)
                webBrowsers = graph.webBrowsers()
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = t(R.string.web_browser_remove_failed)
            } finally { busy = false }
        }
    }

    private fun webPairMessage(error: Throwable): String {
        val status = when (error) {
            is SchulnetzHttpException -> error.status
            is java.io.IOException -> 0
            is java.util.concurrent.TimeoutException -> 0
            else -> -1
        }
        val generic = when (ch.fasrv.fanotes.schulnetz.webPairFailure(status)) {
            ch.fasrv.fanotes.schulnetz.WebPairFailure.UNKNOWN_CODE -> t(R.string.web_pair_unknown)
            ch.fasrv.fanotes.schulnetz.WebPairFailure.ALREADY_FINISHED -> t(R.string.web_pair_finished)
            ch.fasrv.fanotes.schulnetz.WebPairFailure.TOO_MANY_TRIES -> t(R.string.web_pair_too_many)
            ch.fasrv.fanotes.schulnetz.WebPairFailure.TOO_MANY_CONNECTIONS -> t(R.string.web_pair_too_many_connections)
            ch.fasrv.fanotes.schulnetz.WebPairFailure.OFFLINE -> t(R.string.web_pair_offline)
            ch.fasrv.fanotes.schulnetz.WebPairFailure.OTHER -> t(R.string.web_pair_failed)
        }
        val offline = error is java.io.IOException
        val text = ch.fasrv.fanotes.schulnetz.webPairErrorText(
            generic = generic,
            status = (error as? SchulnetzHttpException)?.status ?: 0,
            serverMessage = error.message ?: error.javaClass.simpleName,
            offline = offline,
            offlineText = t(R.string.web_pair_no_server),
        )
        ch.fasrv.fanotes.schulnetz.DiagnosticTrace.record(
            "pairing", "web-pair", 0, if (offline) "offline" else "error",
            if (status > 0) "HTTP $status ${error.message.orEmpty()}" else error.javaClass.simpleName + " " + error.message.orEmpty(),
        )
        return text
    }

    /** Re-reads whether the shown TAM connection keeps a saved password (the settings page asks when it opens). */
    fun refreshTamPasswordState() {
        tamPasswordSaved = shownProvider == SchoolProvider.TAM && graph.current().tamPasswordSaved()
    }

    /** Deletes the saved TAM password of the shown connection. */
    fun forgetTamPassword() {
        val deleted = graph.current().forgetTamPassword("user")
        refreshTamPasswordState()
        message = t(if (deleted) R.string.tam_password_removed else R.string.tam_password_remove_failed)
    }

    fun saveTamCalendarLink(url: String) {
        when (graph.current().setTamCalendarUrl(url)) {
            TamLinkResult.SAVED -> {
                tamCalendarLink = graph.current().tamCalendarUrl()
                message = t(R.string.tam_calendar_link_saved)
                refreshSchool()
            }
            TamLinkResult.INVALID -> message = t(R.string.tam_calendar_link_invalid)
            TamLinkResult.STORAGE_FAILED -> message = t(R.string.tam_calendar_link_storage_failed)
        }
    }

    fun onWebLoginFinished() {
        val html = SchulnetzLoginBridge.landingHtml
        val url = SchulnetzLoginBridge.landingUrl
        val provider = SchulnetzLoginBridge.provider
        val loginMethod = SchulnetzLoginBridge.loginMethod
        val loginHosts = SchulnetzLoginBridge.loginHosts
        val credential = SchulnetzLoginBridge.takeTamCredential()
        SchulnetzLoginBridge.loginMethod = ""
        SchulnetzLoginBridge.loginHosts = emptyList()
        SchulnetzLoginBridge.landingHtml = ""
        SchulnetzLoginBridge.landingUrl = ""
        SchulnetzLoginBridge.provider = ""
        if (SchoolProvider.of(provider) == SchoolProvider.TAM) {
            graph.finishTamLogin(true, html, loginMethod, loginHosts, credential)
            refreshTamPasswordState()
            message = t(if (credential?.save == true) R.string.tam_connected_password_saved else R.string.tam_connected)
            return
        }
        // The page and cookies of the connection that is signing in, not of the one shown.
        val slot = graph.loginSlot()
        val base = graph.loginBaseUrl()
        val web = extractWebSession(url, html, base)
        val php = phpSessionCookie(base, slot)
        if (web == null) {
            graph.schulnetzLog.info("visible login bridge empty url=${redactSchulnetzSecrets(url)} cookieNames=${cookieNames(runCatching { SchoolCookies.manager(slot).getCookie(base) }.getOrNull().orEmpty()).joinToString("|")}")
            graph.finishVisibleLogin(null)
            message = t(R.string.signin_cancelled)
            return
        }
        graph.finishVisibleLogin(web.copy(phpSessionId = php))
        message = t(R.string.schulnetz_connected)
    }

    fun onWebLoginCancelled() {
        val viewing = graph.viewingSession
        if (graph.loginProvider() == SchoolProvider.TAM) graph.finishTamLogin(false) else graph.finishVisibleLogin(null)
        if (!viewing) message = t(R.string.signin_cancelled)
    }

    fun shareDebug(context: Context) {
        val app = context.applicationContext
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val raw = debugHtml.ifBlank { graph.debugHtml() }
                val body = buildString {
                    if (raw.isBlank()) appendLine(t(R.string.no_school_page_saved))
                    else append(redactSchulnetzSecrets(raw).take(400_000))
                    appendLine()
                    append(graph.shareMeta())
                }
                val file = File(app.cacheDir, "share").apply { mkdirs() }.resolve("schulnetz-seite.html")
                file.writeText(body)
                withContext(Dispatchers.Main) { shareFile(app, t(R.string.share_school_page), file, "text/html", body.take(20_000)) }
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                graph.schulnetzLog.error(error)
                withContext(Dispatchers.Main) {
                    Toast.makeText(app, t(R.string.could_not_share, error.message?.let(::shownText) ?: t(R.string.unknown)), Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    fun shareLogs(context: Context, includeCaptures: Boolean = false) {
        val app = context.applicationContext
        viewModelScope.launch(Dispatchers.IO) {
            try {
                graph.trail.action("share-logs")
                graph.schulnetzLog.info("share logs ${graph.trail.snapshot()}")
                val file = graph.buildShareZip(includeCaptures)
                withContext(Dispatchers.Main) { shareFile(app, t(R.string.share_diagnostics), file, "application/zip", t(R.string.school_diagnostics)) }
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                graph.schulnetzLog.error(error)
                withContext(Dispatchers.Main) {
                    Toast.makeText(app, t(R.string.could_not_share, error.message?.let(::shownText) ?: t(R.string.unknown)), Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    /** [history]: what the confirmed dialog said (CompanionGraph.unlinkChoice). */
    fun unlink(history: UnlinkHistory, school: String = graph.current().id) {
        if (demo) { stopDemo(); return }
        if (busy) return
        busy = true
        viewModelScope.launch {
            try {
                graph.gate.exclusive("disconnect") {
                    val dropped = graph.disconnectOnServer(history, school)
                    withContext(Dispatchers.IO) { graph.disconnectSchool(serverDropped = dropped, id = school) }
                    graph.updateDisconnectNotice()
                }
                // A server that did not answer keeps the sign-in until it does: that is said, not "disconnected".
                message = t(if (graph.disconnectWaits()) R.string.schulnetz_disconnect_waiting else R.string.schulnetz_disconnected)
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (error: Exception) { message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_disconnect) }
            finally { busy = false }
        }
    }

    /** The changed and deleted grades the FaNotes account keeps, as the server lists them. Null while loading. */
    var keptGrades by mutableStateOf<List<ch.fasrv.fanotes.schulnetz.GradeTrack>?>(null)
    var keptGradesFailed by mutableStateOf(false)

    fun loadKeptGrades() {
        keptGrades = null
        keptGradesFailed = false
        viewModelScope.launch {
            try { keptGrades = graph.keptGrades() }
            catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (error: Exception) { graph.schulnetzLog.error(error); keptGradesFailed = true }
        }
    }

    fun deleteGradeHistory() {
        if (busy) return
        busy = true
        viewModelScope.launch {
            try {
                graph.deleteGradeHistory()
                keptGrades = emptyList()
                snapshot = graph.snapshot.value
                message = t(R.string.grade_history_deleted)
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (error: Exception) { graph.schulnetzLog.error(error); message = t(R.string.could_not_delete_grade_history) }
            finally { busy = false }
        }
    }

    fun chooseTheme(id: String) {
        theme = id
        updateDesk(desk.copy(theme = id))
    }

    fun updateDesk(next: DeskPrefs) {
        desk = next
        theme = next.theme
        deskGeneration++
        deskPending++
        viewModelScope.launch {
            try {
                writes.lock()
                try { withContext(Dispatchers.IO) { graph.saveDeskPrefs(next) } } finally { writes.unlock() }
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_save_prefs) }
            finally { deskPending--; if (deskPending == 0) reload() }
        }
    }

    /** Shows an edit at once, while its schools are still on screen, and writes it to them. */
    private fun editLists(view: SchoolView, shown: () -> Unit, write: (SchoolView) -> Unit) {
        if (view.sameSchools(listView)) shown()
        val bound = graph.refreshed(view)
        perform { write(bound) }
    }

    fun hideLesson(event: AgendaEvent, series: Boolean, view: SchoolView = listView) {
        val change = { rules: List<HiddenLesson> -> if (series) hideSeries(event, rules) else hideOnce(event, rules) }
        editLists(view, { hidden = change(hidden) }) { graph.editHiddenLessons(it, change) }
    }

    /** The planned absences of [view]: those on screen, or what it showed before another school was chosen. */
    fun plannedIn(view: SchoolView): List<ch.fasrv.fanotes.schulnetz.PlannedAbsence> = if (view.sameSchools(listView)) plannedAbsences else view.planned()

    private fun editPlanned(view: SchoolView, change: (List<ch.fasrv.fanotes.schulnetz.PlannedAbsence>) -> List<ch.fasrv.fanotes.schulnetz.PlannedAbsence>) =
        editLists(view, { plannedAbsences = change(plannedAbsences) }) { graph.editPlannedAbsences(it, change) }

    /** Marks a future lesson as a planned absence, or removes the mark. Local only; Schulnetz is never written. */
    fun togglePlannedAbsence(event: AgendaEvent, view: SchoolView = listView) {
        val existing = ch.fasrv.fanotes.schulnetz.plannedFor(event, plannedIn(view))
        val now = System.currentTimeMillis()
        editPlanned(view) { items -> if (existing != null) items.filterNot { it.id == existing.id } else ch.fasrv.fanotes.schulnetz.planAbsence(event, items, now) }
    }

    fun removePlannedAbsence(id: String) = editPlanned(listView) { items -> items.filterNot { it.id == id } }

    fun restoreLesson(id: String) {
        val change = { rules: List<HiddenLesson> -> rules.filterNot { it.id == id } }
        editLists(listView, { hidden = change(hidden) }) { graph.editHiddenLessons(it, change) }
    }

    fun renameCourse(key: String, name: String) {
        val aliases = desk.courseAliases.toMutableMap()
        val stored = key.trim().lowercase()
        if (stored.isBlank()) return
        if (name.isBlank()) aliases.remove(stored) else aliases[stored] = name.trim()
        updateDesk(desk.copy(courseAliases = aliases))
    }

    fun toggleSetting(name: String) {
        val view = listView
        val flipped = when (name) {
            "enabled" -> settings.copy(enabled = !settings.enabled)
            "gradeNew" -> settings.copy(gradeNew = !settings.gradeNew)
            "gradeChanged" -> settings.copy(gradeChanged = !settings.gradeChanged)
            "lessonCancelled" -> settings.copy(lessonCancelled = !settings.lessonCancelled)
            "lessonChanged" -> settings.copy(lessonChanged = !settings.lessonChanged)
            "examNew" -> settings.copy(examNew = !settings.examNew)
            "examMoved" -> settings.copy(examMoved = !settings.examMoved)
            "examCancelled" -> settings.copy(examCancelled = !settings.examCancelled)
            "examRoom" -> settings.copy(examRoom = !settings.examRoom)
            "appointmentNew" -> settings.copy(appointmentNew = !settings.appointmentNew)
            "messageNew" -> settings.copy(messageNew = !settings.messageNew)
            "absences" -> settings.copy(absences = !settings.absences)
            "deadlines" -> settings.copy(deadlines = !settings.deadlines)
            "guessGrades" -> settings.copy(guessGrades = !settings.guessGrades)
            "grades" -> settings.copy(gradeNew = !settings.grades, gradeChanged = !settings.grades)
            "timetable" -> settings.copy(lessonCancelled = !settings.timetable, lessonChanged = !settings.timetable)
            "exams" -> settings.copy(
                examNew = !settings.exams,
                examMoved = !settings.exams,
                examCancelled = !settings.exams,
                examRoom = !settings.exams,
            )
            "events" -> settings.copy(appointmentNew = !settings.events, messageNew = !settings.events)
            "commuteDelay" -> settings.copy(commuteDelay = !settings.commuteDelay)
            "commuteCancelled" -> settings.copy(commuteCancelled = !settings.commuteCancelled)
            "commuteLessonEnd" -> settings.copy(commuteLessonEnd = !settings.commuteLessonEnd)
            "commute" -> settings.copy(commute = !settings.commute, commuteDelay = !settings.commute, commuteCancelled = !settings.commute, commuteLessonEnd = !settings.commute)
            else -> return
        }
        val next = flipped.aligned()
        settings = next
        // Not stored must not look stored: the switch goes back to what is.
        if (!graph.setNotifySettings(view, next)) { reloadShownConnection(); return }
        if (next.guessGrades) refreshUnrevealed() else revealQueue = emptyList()
    }

    fun toggleTask(task: HomeworkTask) {
        tasks = tasks.map { if (it.id == task.id) it.copy(done = !it.done) else it }
        perform { graph.setHomeworkDone(task.id, !task.done) }
    }
    fun saveTask(task: HomeworkTask, onSaved: () -> Unit, onError: (String) -> Unit = { message = it }, opened: HomeworkTask? = null, onGone: (String) -> Unit = onError, addAgain: Boolean = false) {
        viewModelScope.launch {
            try {
                writes.lock()
                try { withContext(Dispatchers.IO) { graph.saveHomeworkTask(task, opened, addAgain) } } finally { writes.unlock() }
                reload(); onSaved(); message = t(R.string.task_saved)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                (if (error is PlannerEntryGone) onGone else onError)(error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_save_task)) }
        }
    }
    fun deleteTask(task: HomeworkTask) = perform(t(R.string.task_deleted)) { graph.deleteHomeworkTask(task.id) }
    fun saveEvent(event: ch.fasrv.fanotes.desk.CalendarEvent, onSaved: () -> Unit, onError: (String) -> Unit = { message = it }, opened: ch.fasrv.fanotes.desk.CalendarEvent? = null, onGone: (String) -> Unit = onError,
                  ownId: String = java.util.UUID.randomUUID().toString(), addAgain: Boolean = false) {
        viewModelScope.launch {
            try {
                writes.lock()
                try { withContext(Dispatchers.IO) { graph.saveCalendarEvent(event, opened, ownId, addAgain) } } finally { writes.unlock() }
                reload(); onSaved(); message = t(R.string.event_saved)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                (if (error is PlannerEntryGone) onGone else onError)(error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_save_event)) }
        }
    }
    fun deleteEvent(event: ch.fasrv.fanotes.desk.CalendarEvent) = perform(t(R.string.event_deleted)) { graph.deleteCalendarEvent(event.id) }

    fun importHomework(title: String, subject: String, due: String, notes: String) = perform(t(R.string.added_to_your_tasks)) {
        graph.importHomework(title, subject, due, notes)
    }
    fun importExam(event: AgendaEvent) = perform(t(R.string.added_to_your_calendar)) { graph.importExam(event) }

    var planWeek by mutableStateOf(false)
    var iconChoice by mutableStateOf(graph.iconChoice())
    var colors by mutableStateOf<Map<String, String>>(emptyMap())

    fun chooseIcon(context: Context, id: String) {
        val choice = LauncherIcons.choiceOf(id)
        try {
            LauncherIcons.switchTo(context, choice)
        } catch (error: RuntimeException) {
            iconChoice = graph.iconChoice()
            message = t(R.string.could_not_change_icon)
            return
        }
        iconChoice = choice
        graph.setIconChoice(choice)
    }

    fun paintSubject(subject: String, color: String, view: SchoolView = listView) =
        editLists(view, { colors = colors + ch.fasrv.fanotes.schulnetz.colorKeys(subject).associateWith { color } }) { graph.setSubjectColor(it, subject, color) }

    private fun editGuesses(view: SchoolView, change: (List<HypotheticalGrade>) -> List<HypotheticalGrade>) =
        editLists(view, { hypothetical = change(hypothetical) }) { graph.editHypothetical(it, change) }

    fun addHypothetical(courseId: String, title: String, mark: Double, weight: Double, view: SchoolView = listView) {
        val added = HypotheticalGrade(UUID.randomUUID().toString(), courseId, title.ifBlank { t(R.string.local_mark) }, mark, weight)
        editGuesses(view) { grades -> grades.filterNot { it.id == added.id } + added }
    }

    fun clearHypothetical(courseId: String) = editGuesses(listView) { grades -> grades.filter { it.courseId != courseId } }

    fun removeHypothetical(id: String) = editGuesses(listView) { grades -> grades.filter { it.id != id } }

    private fun editBook(view: SchoolView, change: (GradeBook) -> GradeBook) =
        editLists(view, { gradeBook = change(gradeBook) }) { graph.editGradeBook(it, change) }

    /** The school a mark's form was opened for; found again by its ids once the screen was rebuilt. Null until the schools shown together are read. */
    internal fun viewOf(form: GradeForm): SchoolView? = form.school
        ?: listView.takeIf { it.together == form.together && it.schools == form.schools }
        ?: if (form.together) null else SchoolView(false, form.schools, null)

    /** For a mark's dialog, which has to know: written at once, false when nothing was stored. */
    private fun storeMark(view: SchoolView, change: (GradeBook) -> GradeBook): Boolean {
        val stored = runCatching { graph.editGradeBook(graph.refreshed(view), change) }.getOrDefault(false)
        if (stored && view.sameSchools(listView)) gradeBook = change(gradeBook)
        reload()
        return stored
    }

    fun saveOwnGrade(grade: OwnGrade, view: SchoolView = listView): Boolean {
        val clean = GradeBook(own = listOf(grade)).normalized().own.singleOrNull() ?: return false
        return storeMark(view) { book -> book.copy(own = book.own.filterNot { it.id == clean.id } + clean) }
    }

    fun deleteOwnGrade(id: String) = editBook(listView) { book -> book.copy(own = book.own.filterNot { it.id == id }) }

    fun saveCollectiveGrade(grade: CollectiveGrade, view: SchoolView = listView): Boolean {
        val clean = GradeBook(collective = listOf(grade)).normalized().collective.singleOrNull() ?: return false
        return storeMark(view) { book -> book.copy(collective = book.collective.filterNot { it.id == clean.id } + clean) }
    }

    fun deleteCollectiveGrade(id: String) = editBook(listView) { book -> book.copy(collective = book.collective.filterNot { it.id == id }) }

    fun saveGradeAdjustment(adjustment: GradeAdjustment, view: SchoolView = listView) {
        val clean = adjustment.cleaned()
        if (clean == null) restoreGradeAdjustment(adjustment.targetId, view)
        else editBook(view) { book -> book.copy(adjustments = book.adjustments.filterNot { it.targetId == clean.targetId } + clean) }
    }

    fun restoreGradeAdjustment(targetId: String, view: SchoolView = listView) =
        editBook(view) { book -> book.copy(adjustments = book.adjustments.filterNot { it.targetId == targetId }) }

    fun archiveCourse(courseId: String, view: SchoolView = listView) {
        if (courseId.isBlank()) return
        editBook(view) { book -> book.copy(archivedCourseIds = (book.archivedCourseIds + courseId).distinct()) }
    }

    fun restoreCourse(courseId: String) = editBook(listView) { book -> book.copy(archivedCourseIds = book.archivedCourseIds.filterNot { it == courseId }) }

    fun createNote(title: String) {
        viewModelScope.launch {
            try {
                val folder = if (route.destination == Destination.Notes) noteFolder else ""
                val path = writes.withLock { withContext(Dispatchers.IO) { graph.store.createUniqueMarkdown(folder, title.ifBlank { t(R.string.untitled_note) }).also { graph.engine.notifyLocalChange() } } }
                openNote(path); reload()
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message = error.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_create_note) }
        }
    }
    suspend fun searchDocuments(query: String): List<DocHit> = graph.docSearch.search(query)

    /**
     * Stores the picked files in [folder] (default: the open folder). A PDF becomes a PDF note; every other
     * type is copied as a plain file under its own name, streamed to disk. One file failing never stops the rest;
     * a single message sums it up. The files go up at once and in the background, and each row tells the truth about it.
     */
    fun uploadFiles(context: Context, uris: List<android.net.Uri>, folder: String = noteFolder) {
        if (uris.isEmpty()) return
        var summary: UploadOutcome? = null
        perform(onSuccess = { summary?.let { message = uploadMessage(it) } }) {
            val resolver = context.contentResolver
            val added = mutableListOf<String>()
            val tooLarge = mutableListOf<String>()
            val failed = mutableListOf<String>()
            for (uri in uris) {
                var name = "File"
                var size = -1L
                try {
                    resolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { c ->
                        if (c.moveToFirst()) {
                            c.getString(0)?.takeIf { it.isNotBlank() }?.let { name = it }
                            if (!c.isNull(1)) size = c.getLong(1)
                        }
                    }
                    if (size > UPLOAD_MAX_BYTES) { tooLarge += name; continue }
                    val input = resolver.openInputStream(uri) ?: throw java.io.IOException("unreadable")
                    input.use {
                        val isPdf = resolver.getType(uri) == "application/pdf" || name.endsWith(".pdf", true)
                        added += if (isPdf) graph.store.importUniquePdf(folder, name, readBounded(it, UPLOAD_MAX_BYTES))
                        else graph.store.importFile(folder, name, it, UPLOAD_MAX_BYTES)
                    }
                } catch (error: FileTooLargeException) {
                    tooLarge += name
                } catch (error: Exception) {
                    if (error is kotlinx.coroutines.CancellationException) throw error
                    failed += name
                }
            }
            // Sign-in state as the engine knows it: files added without an account stay on this phone.
            val signedIn = graph.engine.state.value.let { it.account != null && it.status != ch.fasrv.fanotes.sync.SyncStatus.SIGNED_OUT }
            if (added.isNotEmpty() && signedIn) {
                // The row shows what happens to each file; the sync cycle starts now and goes on in a background job.
                graph.uploadWatch.add(added)
                graph.uploadNow(added)
            } else if (added.isNotEmpty()) {
                graph.engine.notifyLocalChange()
            }
            summary = UploadOutcome(added.size, tooLarge, failed, signedIn)
        }
    }

    private fun uploadMessage(summary: UploadOutcome): String {
        val (uploaded, tooLarge, failed, signedIn) = summary
        // Nothing is "uploaded" yet: the file row says so once the server has it.
        val started = if (signedIn) R.plurals.upload_started else R.plurals.upload_saved_local
        if (tooLarge.isEmpty() && failed.isEmpty()) return tp(started, uploaded, uploaded)
        if (uploaded == 0 && failed.isEmpty() && tooLarge.size == 1) return t(R.string.upload_large_one, tooLarge.first())
        val parts = mutableListOf<String>()
        if (uploaded > 0) parts += tp(if (signedIn) R.plurals.upload_part_started else R.plurals.upload_part_saved_local, uploaded, uploaded)
        if (tooLarge.isNotEmpty()) parts += tp(R.plurals.upload_part_large, tooLarge.size, tooLarge.size) + " (" + tooLarge.take(3).joinToString(", ") + ")"
        if (failed.isNotEmpty()) parts += tp(R.plurals.upload_part_failed, failed.size, failed.size)
        return parts.joinToString(", ")
    }

    fun createFolder(title: String) = perform(t(R.string.folder_created)) { graph.store.createFolder(noteFolder, title); graph.engine.notifyLocalChange() }
    fun renameNote(node: VaultNode, title: String) = perform(t(R.string.renamed)) {
        changingNote(node.path) { graph.store.rename(node.path, title) }
        graph.engine.notifyLocalChange()
    }
    /** "Give the PDF its own name" (FANOTE_FORMAT.md 11.6): a free one, only after the tap; the page then opens under it. */
    fun givePdfItsOwnName(open: NoteEditorController) {
        var next = open.path
        perform(t(R.string.renamed), onSuccess = { if (editor === open) openNote(next) }) {
            next = changingNote(open.path) { graph.store.rename(open.path, graph.store.pdfOwnTitle(open.path)) }
            graph.engine.notifyLocalChange()
        }
    }
    fun moveNote(node: VaultNode, folder: String) = perform(t(R.string.moved)) {
        changingNote(node.path) { graph.store.moveEntry(node.path, folder) }
        graph.engine.notifyLocalChange()
    }
    fun duplicateNote(node: VaultNode) = perform(t(R.string.note_duplicated)) {
        changingNote(node.path) { graph.store.duplicateNote(node.path) }
        graph.engine.notifyLocalChange()
    }
    fun trashNote(node: VaultNode) = perform(t(R.string.moved_to_recently_deleted)) {
        changingNote(node.path) { graph.store.trashEntry(node.path, UUID.randomUUID().toString(), ch.fasrv.fanotes.famd.isoNow()) }
        graph.engine.notifyLocalChange()
    }
    /**
     * Runs [change] on the entry [shown] of the library with the conversion kept off it (see NoteGate), and only on that
     * very file. One that is gone (converted, moved or deleted since the list was read) is not looked for under another
     * name: that can be another note. The list is read again and the user chooses anew. Blocks: never on the main thread.
     */
    private fun <T> changingNote(shown: String, change: () -> T): T = graph.noteGate.holding(shown) {
        check(graph.vault.exists(shown)) { t(R.string.note_changed_meanwhile) }
        change()
    }
    /** A note that is put back comes file by file: the conversion is kept off until all of it is there. */
    fun restoreNote(id: String, onRestored: () -> Unit = {}) = perform(t(R.string.note_restored), onRestored) {
        graph.noteGate.holdingAll { graph.store.restoreTrash(id) }
        graph.engine.notifyLocalChange()
    }

    fun openNotify(intent: Intent?) {
        if (intent == null) return
        val origin = intent.getStringExtra(CompanionAlerts.EXTRA_CONNECTION)?.takeIf { it.isNotBlank() && connections.byId(it) != null }
        val payload = intent.getStringExtra(CompanionAlerts.EXTRA_PAYLOAD).orEmpty()
        val fromPayload = payload.takeIf { it.isNotBlank() }?.let { ch.fasrv.fanotes.schulnetz.changeFromPayload(it) }
        val category = intent.getStringExtra(CompanionAlerts.EXTRA_CATEGORY).orEmpty()
        val targetId = intent.getStringExtra(CompanionAlerts.EXTRA_TARGET_ID).orEmpty()
        val extrasIds = intent.getStringArrayListExtra(CompanionAlerts.EXTRA_TARGET_IDS).orEmpty()
        val nowhere = fromPayload == null && category.isBlank() && targetId.isBlank() && extrasIds.isEmpty()
        // A notice opens the connection it belongs to; shown together, it is already on the screen.
        val other = origin?.takeIf { !showsAll && it != connections.active?.id }
        if (nowhere && other == null) return
        // Asked before the school is switched: under another one the typed route could not be saved any more.
        if (askBeforeDroppingRoute { openNotify(intent) }) return
        other?.let(::showConnection)
        if (nowhere) return
        val change = fromPayload ?: ch.fasrv.fanotes.schulnetz.SchulnetzChange(
            id = targetId.ifBlank { "notify" },
            category = category.ifBlank { "event" },
            title = "",
            body = "",
            targetId = targetId,
            courseId = intent.getStringExtra(CompanionAlerts.EXTRA_COURSE_ID).orEmpty(),
            date = intent.getStringExtra(CompanionAlerts.EXTRA_DATE).orEmpty(),
            targetIds = extrasIds.ifEmpty { targetId.split(',').map { it.trim() }.filter { it.isNotBlank() } },
        )
        val link = ch.fasrv.fanotes.schulnetz.notifyLinkOf(change)
        applyNotify(if (origin != null && showsAll) graph.shownLink(origin, link) else link)
    }

    fun applyNotify(link: ch.fasrv.fanotes.schulnetz.NotifyLink) {
        if (editor == null) { applyNotificationRoute(link); return }
        val request = newEditorRequest()
        viewModelScope.launch {
            editorSwitch.withLock {
                val current = editor
                if (current?.close() != false) { editor = null; editorPath = null; showKept(current); applyNotificationRoute(link) }
                else askToLeave(current, request, replaced = false) { applyNotificationRoute(link) }
            }
        }
    }
    private fun applyNotificationRoute(link: ch.fasrv.fanotes.schulnetz.NotifyLink) {
        if (askBeforeDroppingRoute { applyNotificationRoute(link) }) return
        val probeRef = link.ids.firstOrNull { it.startsWith("probe") }.orEmpty()
        if (probeRef.isNotEmpty()) DiagnosticTrace.record("push", "tap", 0, "ok", probeRef)
        val route = ch.fasrv.fanotes.schulnetz.routeNotify(link, snapshot)
        history = emptyList()
        this.route = companionRoute(route)
        if (route.section == "Pendeln") {
            commuteDetailId = route.highlightIds.firstOrNull().orEmpty()
            commuteTripLink(route.highlightIds)?.let { commuteTrip = it }
            refreshCommute(force = true)
        }
        focusCourseId = route.courseId
        highlightIds = route.highlightIds.toSet()
        if (route.day.isNotBlank()) {
            runCatching { day = java.time.LocalDate.parse(route.day.take(10)) }
            planWeek = false
        }
        if (route.hint.isNotBlank()) message = shownText(route.hint)
        refreshUnrevealed()
        if (link.kind == "grade" && settings.guessGrades) openReveal(route.highlightIds)
    }

    fun testPush(context: Context) {
        CompanionAlerts.forget(context, "push-test")
        CompanionAlerts.showTest(context)
        viewModelScope.launch {
            val auth = runCatching { graph.schoolAuth() }.getOrNull()
            if (auth == null || !link.linked) {
                message = if (CompanionAlerts.notificationsAllowed(context)) t(R.string.local_test_sent) else t(R.string.notifications_off_settings)
                return@launch
            }
            runCatching { withContext(Dispatchers.IO) { graph.client.testPush(auth) } }
                .onSuccess { message = t(R.string.test_notification_sent) }
                .onFailure { error ->
                    message = t(R.string.local_notification_server, shownText(error.message))
                }
        }
    }

    fun setDiagnosticMode(enabled: Boolean) {
        graph.setDiagnosticMode(enabled)
        diagnosticOn = enabled
        diagnosticTick += 1
    }

    fun selectDiagnosticScenario(id: String) {
        if (!diagnosticOn) return
        val next = if (diagnosticScenario.id() == id) ch.fasrv.fanotes.schulnetz.DiagnosticScenario.OFF else ch.fasrv.fanotes.schulnetz.DiagnosticScenario.fromId(id)
        diagnosticScenario = next
        graph.setDiagnosticScenario(next.id())
    }

    fun bumpDiagnostics() { diagnosticTick += 1 }

    private var lastHeapMb = -1L

    // Derived school data the screens show. Built off the main thread when a snapshot arrives;
    // a screen that asks first builds it once and every later frame, scroll and tab return reuses it.
    private class TallyMemo(val snapshot: SchulnetzSnapshot, val tally: ch.fasrv.fanotes.schulnetz.AbsenceTally)
    private class ProvisionalMemo(val snapshot: SchulnetzSnapshot, val planned: List<ch.fasrv.fanotes.schulnetz.PlannedAbsence>, val day: java.time.LocalDate, val tally: ch.fasrv.fanotes.schulnetz.ProvisionalTally)
    private class StripMemo(val snapshot: SchulnetzSnapshot, val hidden: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>, val minute: Long, val rows: List<ch.fasrv.fanotes.schulnetz.WidgetRow>) {
        fun matches(snap: SchulnetzSnapshot, hiddenList: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>, at: Long) =
            snapshot === snap && minute == at && hidden == hiddenList
    }
    @Volatile private var tallyMemo: TallyMemo? = null
    @Volatile private var provisionalMemo: ProvisionalMemo? = null
    @Volatile private var stripMemo: StripMemo? = null

    /** Absence points of the shown snapshot. */
    fun absencePoints(): ch.fasrv.fanotes.schulnetz.AbsenceTally {
        val snap = snapshot
        tallyMemo?.takeIf { it.snapshot === snap }?.let { return it.tally }
        return graph.absenceTally(snap).also { tallyMemo = TallyMemo(snap, it) }
    }

    /** Booked, open and planned absences together. */
    fun provisionalPoints(day: java.time.LocalDate = java.time.LocalDate.now()): ch.fasrv.fanotes.schulnetz.ProvisionalTally {
        val snap = snapshot
        val planned = plannedAbsences
        provisionalMemo?.takeIf { it.snapshot === snap && it.planned == planned && it.day == day }?.let { return it.tally }
        return graph.provisionalTally(snap, planned, day).also { provisionalMemo = ProvisionalMemo(snap, planned, day, it) }
    }

    /** The Heute lesson strip for this minute, if it is already built. */
    fun cachedLessonStrip(minute: Long): List<ch.fasrv.fanotes.schulnetz.WidgetRow>? =
        stripMemo?.takeIf { it.matches(snapshot, hidden, minute) }?.rows

    /** Builds the Heute lesson strip off the main thread; once per snapshot, setting change and minute. */
    suspend fun lessonStrip(now: java.time.Instant, zone: java.time.ZoneId): List<ch.fasrv.fanotes.schulnetz.WidgetRow> {
        val minute = now.epochSecond / 60
        val snap = snapshot
        val hiddenList = hidden
        stripMemo?.takeIf { it.matches(snap, hiddenList, minute) }?.let { return it.rows }
        val rows = withContext(Dispatchers.Default) { ch.fasrv.fanotes.schulnetz.widgetRows(snap.events, snap.exams, hiddenList, now, zone) }
        stripMemo = StripMemo(snap, hiddenList, minute, rows)
        return rows
    }

    private fun warmDerived(snap: SchulnetzSnapshot, planned: List<ch.fasrv.fanotes.schulnetz.PlannedAbsence>, day: java.time.LocalDate) {
        val tally = graph.absenceTally(snap)
        tallyMemo = TallyMemo(snap, tally)
        provisionalMemo = ProvisionalMemo(snap, planned, day, graph.provisionalTally(snap, planned, day))
    }

    private var agendaCacheId = ""
    private var agendaCacheDays: Map<java.time.LocalDate, List<AgendaEntry>> = emptyMap()

    private fun agendaIdentity(snap: SchulnetzSnapshot, cal: ch.fasrv.fanotes.desk.CalendarDocument, taskList: List<ch.fasrv.fanotes.desk.HomeworkTask>, hiddenList: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>): String {
        val tasks = taskList.fold(1) { acc, task -> 31 * acc + task.updatedAt.hashCode() + task.title.hashCode() + task.done.hashCode() + task.dueDate.hashCode() }
        val local = cal.events.fold(1) { acc, event -> 31 * acc + event.id.hashCode() + event.start.hashCode() + event.title.hashCode() }
        val hiddenHash = hiddenList.fold(1) { acc, item -> 31 * acc + item.hashCode() }
        return "${snap.fetchedAt}|${snap.revision}|${snap.events.size}|${snap.exams.size}|$hiddenHash|$local|$tasks"
    }

    private fun rememberAgenda(snap: SchulnetzSnapshot, cal: ch.fasrv.fanotes.desk.CalendarDocument, taskList: List<ch.fasrv.fanotes.desk.HomeworkTask>, hiddenList: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>, built: Map<java.time.LocalDate, List<AgendaEntry>>) {
        val id = agendaIdentity(snap, cal, taskList, hiddenList)
        val merged = if (agendaCacheId == id) agendaCacheDays + built else built
        agendaCacheDays = if (merged.size <= 42) merged else {
            // Full (the planner went through several weeks): keep what Heute and the shown week need, so going back to
            // Heute does not build its two weeks on the main thread; drop the other weeks.
            val today = java.time.LocalDate.now(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE)
            val keep = (0L..14L).map { today.plusDays(it) }.toSet() + ch.fasrv.fanotes.schulnetz.schoolWeek(today, true) +
                ch.fasrv.fanotes.schulnetz.schoolWeek(day, true) + built.keys
            merged.filterKeys { it in keep }
        }
        agendaCacheId = id
    }

    /** Reuses a timetable built off the main thread. A miss still builds the requested days. */
    fun cachedAgenda(days: List<java.time.LocalDate>, zone: java.time.ZoneId): Map<java.time.LocalDate, List<AgendaEntry>> {
        val id = agendaIdentity(snapshot, calendar, tasks, hidden)
        if (agendaCacheId == id && days.all { it in agendaCacheDays }) return days.associateWith { agendaCacheDays[it].orEmpty() }
        val built = agendaForDays(days, snapshot, calendar, tasks, hidden, zone)
        rememberAgenda(snapshot, calendar, tasks, hidden, built)
        return days.associateWith { agendaCacheDays[it].orEmpty() }
    }

    private fun warmAgenda() {
        val snap = snapshot
        val cal = calendar
        val taskList = tasks
        val hiddenList = hidden
        val selected = day
        viewModelScope.launch(kotlinx.coroutines.Dispatchers.Default) {
            val zone = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE
            val today = java.time.LocalDate.now(zone)
            val days = ((0L..14L).map { today.plusDays(it) } + ch.fasrv.fanotes.schulnetz.schoolWeek(selected, true)).distinct()
            val built = agendaForDays(days, snap, cal, taskList, hiddenList, zone)
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main.immediate) {
                if (agendaIdentity(snapshot, calendar, tasks, hidden) == agendaIdentity(snap, cal, taskList, hiddenList)) {
                    rememberAgenda(snap, cal, taskList, hiddenList, built)
                }
            }
        }
    }

    /** One heap sample. The duration is the change since the previous sample, not proof of a leak. */
    fun noteDiagnosticMemory() {
        if (!DiagnosticTrace.enabled) return
        val runtime = Runtime.getRuntime()
        val usedMb = ((runtime.totalMemory() - runtime.freeMemory()) / (1024L * 1024L)).coerceAtLeast(0L)
        val delta = if (lastHeapMb >= 0L) (usedMb - lastHeapMb).coerceAtLeast(0L) else 0L
        lastHeapMb = usedMb
        DiagnosticTrace.record("memory", "heap", delta, "ok", "usedMb:$usedMb")
        diagnosticTick += 1
    }

    fun prepareDiagnosticExport(): String {
        val state = graph.engine.state.value
        val status = listOf(
            if (link.linked) "Schule: verbunden" else "Schule: getrennt",
            if (graph.fcmToken().isNullOrBlank()) "Push: nicht registriert" else "Push: registriert",
            "Sync: ${diagnosticSyncWord(state.status.name)}",
            "Konflikte: ${state.conflicts.size}",
            "Modus: ${if (diagnosticOn) "an" else "aus"}",
            "Szenario: ${diagnosticScenario.id()}",
            diagnosticAlertStatus(settings),
        )
        return ch.fasrv.fanotes.schulnetz.diagnosticReport(
            "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
            status,
            DiagnosticTrace.recent(),
        )
    }

    fun shareDiagnosticReport(context: Context, report: String) {
        val app = context.applicationContext
        val safe = report.take(12_000)
        val file = java.io.File(app.cacheDir, "share").apply { mkdirs() }.resolve("kanti-diagnose.txt")
        file.writeText(safe)
        shareFile(app, t(R.string.diagnostic_export), file, "text/plain", safe.take(4_000))
    }

    /**
     * Local cleanup first. The server delete is best-effort and never touches
     * the school cache, the session, or ordinary change rows.
     */
    fun resetDiagnostics(context: Context) {
        graph.clearDiagnosticLocal()
        CompanionAlerts.clearProbeState(context)
        diagnosticOn = false
        diagnosticScenario = ch.fasrv.fanotes.schulnetz.DiagnosticScenario.OFF
        diagnosticExport = null
        diagnosticTick += 1
        viewModelScope.launch {
            val auth = runCatching { graph.schoolAuth() }.getOrNull()
            val token = graph.fcmToken()
            if (auth == null || !link.linked || token.isNullOrBlank()) {
                message = t(R.string.diagnostic_reset_local)
                return@launch
            }
            runCatching { withContext(Dispatchers.IO) { graph.client.clearProbe(auth, token) } }
                .onSuccess { cleared -> message = if (cleared.failed) t(R.string.diagnostic_reset_server_failed) else t(R.string.diagnostic_reset_done) }
                .onFailure { message = t(R.string.diagnostic_reset_server_failed) }
        }
    }

    /** Waits 25 seconds, then uses the same authenticated probe. The wait survives leaving Recents. */
    fun scheduleProbe(context: Context, scenario: String = "standard") {
        if (!diagnosticOn) {
            message = t(R.string.diagnostic_mode_required)
            return
        }
        if (!link.linked) {
            message = t(R.string.delivery_probe_needs_link)
            return
        }
        if (graph.fcmToken().isNullOrBlank()) {
            message = t(R.string.delivery_probe_needs_token)
            return
        }
        scheduleDelayedProbe(context, scenario)
        message = t(R.string.diagnostic_remote_delayed_body)
    }

    /** Server → Firebase → this device. Does not post a local notification and does not touch school records. */
    fun probeDelivery(context: Context, scenario: String = "standard") {
        if (!diagnosticOn) {
            message = t(R.string.diagnostic_mode_required)
            return
        }
        viewModelScope.launch {
            val auth = runCatching { graph.schoolAuth() }.getOrNull()
            if (auth == null || !link.linked) {
                message = t(R.string.delivery_probe_needs_link)
                return@launch
            }
            val token = graph.fcmToken()
            if (token.isNullOrBlank()) {
                message = t(R.string.delivery_probe_needs_token)
                return@launch
            }
            runCatching { withContext(Dispatchers.IO) { graph.client.probePush(auth, token, scenario) } }
                .onSuccess { ack ->
                    val detail = ack.correlation.takeIf { it.matches(Regex("^probe:[0-9]{1,20}$")) }.orEmpty()
                    DiagnosticTrace.record("push", "sent", 0, "ok", detail)
                    diagnosticTick += 1
                    message = if (ack.probeRemaining >= 0 && ack.clearRemaining >= 0) {
                        t(R.string.delivery_probe_remaining, ack.probeRemaining, ack.clearRemaining)
                    } else {
                        t(R.string.delivery_probe_sent)
                    }
                }
                .onFailure { error ->
                    DiagnosticTrace.record("push", "sent", 0, "error", error.javaClass.simpleName)
                    diagnosticTick += 1
                    message = shownText(error.message).ifBlank { t(R.string.delivery_probe_failed) }
                }
        }
    }

    companion object {
        /** Where the vault is read for [reload]; tests use an immediate dispatcher to make every read that fast. */
        @androidx.annotation.VisibleForTesting
        internal var loadIo: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.IO

        fun factory(graph: CompanionGraph) = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = CompanionModel(graph) as T
        }
    }
}

private fun diagnosticSyncWord(name: String): String = when (name) {
    "UNAVAILABLE" -> "nicht verfügbar"
    "SIGNED_OUT" -> "abgemeldet"
    "IDLE" -> "bereit"
    "SYNCING" -> "synchronisiert"
    "OFFLINE" -> "offline"
    "ERROR" -> "Fehler"
    "PAUSED" -> "pausiert"
    else -> "unbekannt"
}

/** A connection's cookie jar: the app's original one for connection one, its own profile otherwise. */
internal fun exportSsoCookies(slot: String = PRIMARY_SLOT): Map<String, String> {
    val manager = SchoolCookies.manager(slot)
    return SSO_COOKIE_URLS.mapNotNull { url ->
        val host = runCatching { URI(url).host }.getOrNull() ?: return@mapNotNull null
        val cleaned = stripPhpSession(manager.getCookie(url).orEmpty())
        if (cleaned.isBlank()) null else host to cleaned
    }.toMap()
}

internal fun hasMicrosoftCookies(slot: String = PRIMARY_SLOT): Boolean = microsoftCookieNames(slot).isNotBlank()

internal fun microsoftCookieNames(slot: String = PRIMARY_SLOT): String =
    SSO_COOKIE_URLS.mapNotNull { url ->
        val names = cookieNames(runCatching { SchoolCookies.manager(slot).getCookie(url) }.getOrNull().orEmpty())
        val host = runCatching { URI(url).host }.getOrNull() ?: return@mapNotNull null
        if (names.isEmpty()) null else "$host=${names.joinToString("|")}"
    }.joinToString(",")

internal fun sharePathAllowed(cacheDir: File, file: File): Boolean {
    val root = File(cacheDir, "share").canonicalFile
    val target = runCatching { file.canonicalFile }.getOrNull() ?: return false
    return target.path == root.path || target.path.startsWith(root.path + File.separator)
}

internal fun shareFile(context: Context, title: String, file: File, mime: String, extraText: String?) {
    if (!sharePathAllowed(context.cacheDir, file)) {
        val warn = Runnable { Toast.makeText(context, t(R.string.could_not_share_that_file), Toast.LENGTH_LONG).show() }
        if (Looper.myLooper() == Looper.getMainLooper()) warn.run() else Handler(Looper.getMainLooper()).post(warn)
        return
    }
    val send = Runnable {
        try {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
            val intent = Intent(Intent.ACTION_SEND)
                .setType(mime)
                .putExtra(Intent.EXTRA_STREAM, uri)
                .putExtra(Intent.EXTRA_SUBJECT, title)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (!extraText.isNullOrBlank()) intent.putExtra(Intent.EXTRA_TEXT, extraText)
            intent.clipData = ClipData.newRawUri(title, uri)
            val chooser = Intent.createChooser(intent, title)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(chooser)
        } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
            Toast.makeText(context, t(R.string.could_not_share, error.message?.let(::shownText) ?: t(R.string.unknown)), Toast.LENGTH_LONG).show()
        }
    }
    if (Looper.myLooper() == Looper.getMainLooper()) send.run() else Handler(Looper.getMainLooper()).post(send)
}

internal fun phpSessionCookie(baseUrl: String, slot: String = PRIMARY_SLOT): String {
    val raw = runCatching { SchoolCookies.manager(slot).getCookie(baseUrl) }.getOrNull().orEmpty()
    return Regex("PHPSESSID=([^;]+)").find(raw)?.groupValues?.get(1).orEmpty()
}

/** [ink] is a reduced document (see [reduceForThumbnail]); [largeInk] means the handwriting was not parsed for size. */
data class NotePreview(val text: String, val ink: InkDocument, val largeInk: Boolean = false) {
    /** Rough heap this preview holds, for the size-bounded cache. */
    fun estimatedBytes(): Int {
        val points = ink.strokes.sumOf { it.points.size.toLong() }
        return (text.length * 2L + points * 80L + ink.strokes.size * 200L + 400L).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
    }
}

/** Total bytes the preview cache may hold. */
const val PREVIEW_CACHE_BYTES = 8 * 1024 * 1024

/**
 * Largest handwriting file a list preview parses: 2 MB, or a quarter of the open limit when that is smaller.
 * Previews decode one at a time (previewDispatcher), so this is the only preview parse in flight.
 * Anything above is shown as large handwriting without a thumbnail.
 */
fun previewParseLimit(readLimit: Long): Long = minOf(2L * 1024 * 1024, readLimit / 4)

/** A short, name-free id for a path, for the diagnostic log. */
fun shortHash(path: String): String = Integer.toHexString(path.hashCode())

/** Heap numbers for the diagnostic log (MB). */
fun heapSummary(): String {
    val r = Runtime.getRuntime()
    return "heapMaxMb=${r.maxMemory() shr 20} heapUsedMb=${(r.totalMemory() - r.freeMemory()) shr 20}"
}
data class NoteResult(val node: VaultNode, val excerpt: String)

/** Runs [block]; an exception (not a cancellation) goes to [onFailure] instead of escaping into the app's crash handler. */
internal suspend fun reportFailure(onFailure: (Exception) -> Unit, block: suspend () -> Unit): Boolean = try {
    block(); true
} catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled } catch (failure: Exception) { onFailure(failure); false }
