package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import ch.fasrv.fanotes.desk.AutosaveLimit
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.homeworkChannelIdValid
import ch.fasrv.fanotes.desk.homeworkPublishBody
import ch.fasrv.fanotes.desk.homeworkPublishUrl
import ch.fasrv.fanotes.desk.homeworkSecretReady
import ch.fasrv.fanotes.desk.homeworkTasksFromApiJson
import ch.fasrv.fanotes.desk.mergeHomeworkFromRemote
import ch.fasrv.fanotes.desk.rememberPublishedHomeworkIds
import ch.fasrv.fanotes.desk.runDailyCheck
import ch.fasrv.fanotes.desk.newHomeworkChannelId
import ch.fasrv.fanotes.desk.newHomeworkSecret
import ch.fasrv.fanotes.desk.SearchHit
import ch.fasrv.fanotes.desk.SubjectBook
import ch.fasrv.fanotes.desk.applyReview
import ch.fasrv.fanotes.desk.cardsFromMarkdown
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.loadCalendarMarkdown
import ch.fasrv.fanotes.desk.loadHomeworkMarkdown
import ch.fasrv.fanotes.desk.NoteMarkdownLoad
import ch.fasrv.fanotes.desk.parseCalendarMarkdown
import ch.fasrv.fanotes.desk.FOLDER_COLOR_CHOICES
import ch.fasrv.fanotes.desk.FOLDER_COLORS_PATH
import ch.fasrv.fanotes.desk.isMarkdownConflictPath
import ch.fasrv.fanotes.desk.TEMPLATES_FOLDER
import ch.fasrv.fanotes.desk.NOTE_TEMPLATES
import ch.fasrv.fanotes.desk.NoteStandardBatch
import ch.fasrv.fanotes.desk.convertFamdToCurrentStandard
import ch.fasrv.fanotes.desk.isConvertibleFamdPath
import ch.fasrv.fanotes.desk.StudyPicture
import ch.fasrv.fanotes.desk.aggregateStudy
import ch.fasrv.fanotes.desk.openPageStats
import ch.fasrv.fanotes.desk.mergePageStats
import ch.fasrv.fanotes.desk.parseFolderColors
import ch.fasrv.fanotes.desk.parseVaultMetaOrNull
import ch.fasrv.fanotes.desk.UnreadableVaultFileException
import ch.fasrv.fanotes.desk.parsePageStats
import ch.fasrv.fanotes.desk.profileFolders
import ch.fasrv.fanotes.desk.templatePath
import ch.fasrv.fanotes.desk.templatesToSeed
import ch.fasrv.fanotes.desk.resolveMarkdownConflict
import ch.fasrv.fanotes.desk.serializeFolderColors
import ch.fasrv.fanotes.desk.withFolderColor
import ch.fasrv.fanotes.desk.createNoteBackup
import ch.fasrv.fanotes.desk.noteBackupsJson
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.parseNoteBackups
import ch.fasrv.fanotes.desk.restoreNoteBackup
import ch.fasrv.fanotes.desk.searchTranscriptHits
import ch.fasrv.fanotes.desk.SUBJECT_BOOKS_PATH
import ch.fasrv.fanotes.desk.WorksheetHighlight
import ch.fasrv.fanotes.desk.attachSubjectBook
import ch.fasrv.fanotes.desk.detachSubjectBook
import ch.fasrv.fanotes.desk.parseSubjectBooks
import ch.fasrv.fanotes.desk.parseWorksheetHighlights
import ch.fasrv.fanotes.desk.recordSubjectBookPage
import ch.fasrv.fanotes.desk.serializeSubjectBooks
import ch.fasrv.fanotes.desk.subjectBookForNote
import ch.fasrv.fanotes.desk.parseWorksheetBoxes
import ch.fasrv.fanotes.desk.searchVault
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.desk.Backlink
import ch.fasrv.fanotes.desk.backlinksFor
import ch.fasrv.fanotes.desk.resolveWikiTarget
import ch.fasrv.fanotes.desk.chooseRestoredNote
import ch.fasrv.fanotes.desk.collectNotePaths
import ch.fasrv.fanotes.desk.replaceTranscriptWord
import ch.fasrv.fanotes.desk.addPdfMark
import ch.fasrv.fanotes.desk.readPdfMarks
import ch.fasrv.fanotes.desk.writePdfMarks
import ch.fasrv.fanotes.desk.formatNoteDiff
import ch.fasrv.fanotes.desk.applyNoteTags
import ch.fasrv.fanotes.desk.parseNoteTags
import ch.fasrv.fanotes.desk.applyHomeworkToCalendar
import ch.fasrv.fanotes.desk.exportIcs
import ch.fasrv.fanotes.desk.applyIcsImport
import ch.fasrv.fanotes.desk.DeskTab
import ch.fasrv.fanotes.desk.NoteTrail
import ch.fasrv.fanotes.desk.SwitcherNote
import ch.fasrv.fanotes.desk.WorkspaceMemory
import ch.fasrv.fanotes.desk.forgetNoteHistory
import ch.fasrv.fanotes.desk.isSelfOrInside
import ch.fasrv.fanotes.desk.parseWorkspaceMemory
import ch.fasrv.fanotes.desk.pruneWorkspaceMemory
import ch.fasrv.fanotes.desk.rankSwitcherNotes
import ch.fasrv.fanotes.desk.rememberClosedTab
import ch.fasrv.fanotes.desk.remapNoteHistory
import ch.fasrv.fanotes.desk.NOTE_DOWNLOAD_MISSING
import ch.fasrv.fanotes.desk.NOTE_DOWNLOAD_REFUSED
import ch.fasrv.fanotes.desk.NOTE_DOWNLOAD_SAVED
import ch.fasrv.fanotes.desk.PDF_EXPORT_FAILED
import ch.fasrv.fanotes.desk.PDF_EXPORT_NEEDS_NOTE
import ch.fasrv.fanotes.desk.PDF_EXPORT_SAVED
import ch.fasrv.fanotes.desk.markdownWithFolds
import ch.fasrv.fanotes.desk.remapFolderColors
import ch.fasrv.fanotes.desk.remapPath
import ch.fasrv.fanotes.desk.sortPinnedFirst
import ch.fasrv.fanotes.desk.stepNoteHistory
import ch.fasrv.fanotes.desk.planTabClose
import ch.fasrv.fanotes.desk.tabsToClose
import ch.fasrv.fanotes.desk.togglePinnedTab
import ch.fasrv.fanotes.desk.canDropEntry
import ch.fasrv.fanotes.desk.expandedFoldersJson
import ch.fasrv.fanotes.desk.moveTab
import ch.fasrv.fanotes.desk.parseExpandedFolders
import ch.fasrv.fanotes.desk.remapExpandedFolders
import ch.fasrv.fanotes.desk.revealExpandedFolders
import ch.fasrv.fanotes.desk.toggleExpandedFolder
import ch.fasrv.fanotes.desk.parentFolderOf
import ch.fasrv.fanotes.desk.splitPanePath
import ch.fasrv.fanotes.desk.swappedSplit
import ch.fasrv.fanotes.desk.visitNote
import ch.fasrv.fanotes.desk.wikiTargets
import ch.fasrv.fanotes.desk.workspaceMemoryJson
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.study.afterCheckpoint
import ch.fasrv.fanotes.study.creditAt
import ch.fasrv.fanotes.study.resumed
import ch.fasrv.fanotes.study.toJson
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.keepMarkOnPage
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.SyncConflict
import ch.fasrv.fanotes.sync.SyncStatus
import ch.fasrv.fanotes.vault.HistorySnapshot
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.readNoteHistory
import ch.fasrv.fanotes.vault.OpenNote
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.VaultNode
import ch.fasrv.fanotes.vault.inkRecordPaths
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import ch.fasrv.fanotes.ink.GlyphSample
import ch.fasrv.fanotes.ink.HandwritingSynthesisResult
import ch.fasrv.fanotes.ink.decodeGlyphLibrary
import ch.fasrv.fanotes.ink.encodeGlyphLibrary
import ch.fasrv.fanotes.ink.importGlyphArchive
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import java.io.File

data class BookPaneState(
    val bookPath: String,
    val subjectPath: String,
    val page: Int,
    val pageCount: Int,
    val bitmap: Bitmap?,
    val title: String,
    val needsPassword: Boolean = false,
)

private const val HOMEWORK_UNREADABLE = "Die Hausaufgaben konnten nicht gelesen werden. Die Datei bleibt unverändert."
private const val CALENDAR_UNREADABLE = "Der Kalender konnte nicht gelesen werden. Die Datei bleibt unverändert."

/** How often a save of the task list or calendar merges again when the file changes just before the write. */
private const val MANAGED_WRITE_TRIES = 4
private const val MANAGED_RETRY_MS = 5_000L
/** The wait doubles up to this while a list cannot be saved (a full disk). */
private const val MANAGED_RETRY_MAX_MS = 300_000L
/** How long a change of the folder waits for the saves that run (a folder on a network drive may not answer). */
private const val SWITCH_WAIT_MS = 15_000L
/** How long somebody waits for a picture's record before it is said, and how often it is said again. */
private const val SHEET_WAIT_MS = 3_000L
private const val SHEET_WAIT_AGAIN_MS = 15_000L
internal const val SHEET_WAITS_NOTICE = "Das Arbeitsblatt wird noch gespeichert, aber der Speicher antwortet nicht. So lange bleibt die Notiz offen."
/** Shown when a save fails for a reason that has no friendlier text. */
private const val SAVE_FAILED_NOTICE = "Speichern fehlgeschlagen."
internal const val PHOTO_IMPOSSIBLE_NOTICE = "Das Foto kann nicht aufgenommen werden. Schaffe zuerst Speicherplatz."
private const val PHOTO_WAITS_NOTICE = "Das Foto gehört zu einem anderen Ordner. Es wird eingefügt, sobald dieser wieder geöffnet ist."
internal const val WORK_KEPT_NOTICE = "„{1}“ konnte nicht gespeichert werden. Deine Arbeit liegt in einer Sicherungskopie auf diesem Tablet: Befehl „Sicherungskopien“."
internal const val RECOVERY_RESTORED_NOTICE = "Als neue Notiz geöffnet. Die Sicherungskopie bleibt, bis du sie löschst."
internal const val RECOVERY_PARTIAL_NOTICE = "Nicht alles ließ sich wiederherstellen. Die neue Notiz enthält, was lesbar war. Die Sicherungskopie bleibt."
internal const val RECOVERY_NOTHING_NOTICE = "In dieser Sicherungskopie ist nichts lesbar. Sie bleibt, bis du sie löschst."
internal const val RECOVERY_NO_NOTE_NOTICE = "Diese Sicherungskopie ist zu groß für eine Notiz. Sie bleibt auf diesem Tablet."
internal const val RECOVERY_NO_MEMORY_NOTICE = "Für diese Sicherungskopie reicht der freie Arbeitsspeicher nicht. Sie bleibt auf diesem Tablet."
internal const val WORK_NOT_KEPT_NOTICE = "Die Notiz konnte weder gespeichert noch gesichert werden. Sie bleibt offen: Schaffe zuerst Speicherplatz."
internal const val INK_NOT_LOADED_NOTICE = "Die Handschrift dieser Notiz ist nicht geladen. Sie lässt sich so nur lesen."
private const val VAULT_PERMISSION_LOST_NOTICE =
    "FaNotes darf den gewählten Vault-Ordner nicht mehr öffnen. Wähle ihn im Menü neu; bis dahin siehst du den Vault auf diesem Tablet."
private const val VAULT_UNREACHABLE_NOTICE =
    "Der Vault-Ordner ist nicht erreichbar. Wähle ihn im Menü neu oder nutze den Vault auf diesem Tablet."
/** The open note's entry in [AppGraph.busy]. */
private const val EDITOR_BUSY_OWNER = "editor"
private const val SPLIT_BUSY_OWNER = "split"

/** How long opening another note waits for the stroke under the pen to end. */
private const val PEN_UP_WAIT_MS = 10_000L
private const val PEN_UP_STEP_MS = 20L
/** How often work that arrives while a note is saved is saved again before the note is left; then the page stays. */
private const val SAVE_ROUNDS = 20

/** A Statistik run that finished this recently is shown as it is when the page opens again. */
private const val STATS_FRESH_MS = 60_000L
/** The account statistics book the open note's time and write the device's file this often while the app is in front. */
private const val ACCOUNT_FLUSH_MS = 120_000L
private const val ACCOUNT_MAX_DWELL_MS = 4 * 60 * 60_000L

class FaNotesViewModel(app: Application) : AndroidViewModel(app) {
    // Registered with the process-wide graph in init and removed in onCleared: a finished screen's ViewModel must not
    // stay reachable through the sync listener (B-22).
    private val remoteListener: (List<String>, List<String>) -> Unit = { written, removed ->
        viewModelScope.launch { remoteFilesApplied(written, removed) }
    }

    override fun onCleared() {
        synchronized(graph.remoteListeners) { graph.remoteListeners -= remoteListener }
        graph.openNotes.clear(openNotesOwner)
        pauseAccountStats()
        // A PDF note's page store owns a render thread and a file descriptor.
        releaseBackdrop(backdrop.value)
        releaseBackdrop(splitBackdrop.value)
        super.onCleared()
    }

    /** Opens a `.story` folder in the writing mode (a WebView with the shared editor). */
    fun openStory(path: String) {
        viewModelScope.launch { saveNow() }
        val context = getApplication<Application>()
        context.startActivity(WritingActivity.intent(context, path).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** Imports a Word, Markdown or text file as a new story in a folder. */
    fun importStory(parent: String) {
        val context = getApplication<Application>()
        context.startActivity(WritingActivity.importIntent(context, parent).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** Creates a story in a folder and opens it. */
    fun createStory(parent: String) {
        val context = getApplication<Application>()
        context.startActivity(WritingActivity.createIntent(context, parent).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private val graph = (app as FaNotesApplication).graph
    val session = InkSession(newInkDocument("Note", "dots", isoNow()))
    val tree = MutableStateFlow<List<VaultNode>>(emptyList())
    val open = MutableStateFlow<OpenNote?>(null)

    /**
     * The note in the main view whose handwriting could not be loaded. [open] is null then: its text and PDF pages are
     * shown to read, and nothing on them can be changed, because no change could ever be saved.
     */
    val unloaded = MutableStateFlow<UnloadedNote?>(null)

    /** The same for the split; only valid for the note of [splitPath]. */
    val splitUnloaded = MutableStateFlow<UnloadedNote?>(null)

    val markdown = MutableStateFlow("")
    val tool = MutableStateFlow(InkTool.PEN)
    val style = MutableStateFlow(StrokeStyle())
    val fingerDraws = MutableStateFlow(false)
    val showText = MutableStateFlow(false)
    val outlineJump = MutableStateFlow<Int?>(null)
    val gotoLineInput = MutableStateFlow<String?>(null)
    val foldedHeadings = MutableStateFlow<Set<Int>>(emptySet())
    val confirmRequest = MutableStateFlow<ch.fasrv.fanotes.desk.PendingConfirm?>(null)
    private var confirmAction: (() -> Unit)? = null
    private val bugLog = ch.fasrv.fanotes.desk.BugReportLog()
    val bugReportOpen = MutableStateFlow(false)
    val bugReportMessage = MutableStateFlow<String?>(null)
    val bugReportBusy = MutableStateFlow(false)
    private var paperViews: Map<String, ch.fasrv.fanotes.desk.PaperViewMemoryEntry> =
        ch.fasrv.fanotes.desk.parsePaperViewMemory(graph.readPaperViews())
    val showList = MutableStateFlow(true)
    val sidebarOpen = MutableStateFlow(true)
    val inspectorOpen = MutableStateFlow(false)
    /** Split orientation chosen by the screen from the available space (used while the setting is unset). */
    val splitRowsAuto = MutableStateFlow(false)
    val message = MutableStateFlow<String?>(null)
    val undoTrash = MutableStateFlow<ch.fasrv.fanotes.vault.TrashItem?>(null)
    val stampRequest = MutableStateFlow<String?>(null)
    val taskToggleRequest = MutableStateFlow(0)
    private var consumedTaskToggle = 0
    /** The recovery copies on show; null while their dialog is closed. */
    val recoveryCopies = MutableStateFlow<List<ch.fasrv.fanotes.vault.RecoveryCopy>?>(null)
    /** The copy that is being put into a new note. */
    val restoringCopy = MutableStateFlow<java.io.File?>(null)
    val trashOpen = MutableStateFlow(false)
    val trashItems = MutableStateFlow<List<ch.fasrv.fanotes.vault.TrashItem>>(emptyList())
    val backdrop = MutableStateFlow<List<BackdropSlice>>(emptyList())
    val paperImages = MutableStateFlow<Map<String, Bitmap>>(emptyMap())
    val previewImages = MutableStateFlow<Map<String, Bitmap>>(emptyMap())
    val splitPaperImages = MutableStateFlow<Map<String, Bitmap>>(emptyMap())
    private var paperImageTicket = 0
    private var previewImageTicket = 0
    private var splitImageTicket = 0
    val sync = graph.engine.state.stateIn(viewModelScope, SharingStarted.Eagerly, graph.engine.state.value)
    val workRequestsOpen = MutableStateFlow(false)
    /** True only when the server says the signed-in sync account may send work requests. */
    val workRequestsAllowed = MutableStateFlow(false)
    val workRequests = ch.fasrv.fanotes.desk.WorkRequestsClient(OkHttpWorkRequestsTransport(ch.fasrv.fanotes.sync.OkHttpSyncTransport(defaultHeaders = graph::languageHeader)), { graph.engine.currentSession() })

    /** Toast lifetime lives here, not in the screen: the flow clears itself after a readable time. */
    private var messageSetAt = 0L
    init {
        viewModelScope.launch {
            message.collectLatest { text ->
                if (text.isNullOrBlank()) return@collectLatest
                messageSetAt = android.os.SystemClock.elapsedRealtime()
                kotlinx.coroutines.delay(
                    ch.fasrv.fanotes.desk.toastLifetimeMs(text, hasAction = text == ch.fasrv.fanotes.vault.TRASH_NOTICE || listUndo.value?.notice == text),
                )
                if (message.value == text) message.value = null
            }
        }
        // What a sync had announced is here now, or was put off: a page that waited for it is asked again.
        viewModelScope.launch { sync.map { it.status == ch.fasrv.fanotes.sync.SyncStatus.SYNCING }.distinctUntilChanged().collect { if (!it && treeLoaded) lookAtPdfNames() } }
        // A long sync: the page goes on once the files of its name are here, not only when all others are.
        viewModelScope.launch {
            sync.map { it.progress?.done }.distinctUntilChanged().conflate().collect {
                if (treeLoaded && (unloaded.value?.missing == InkMissing.NAME_ARRIVING || splitUnloaded.value?.missing == InkMissing.NAME_ARRIVING)) {
                    lookAtPdfNames()
                    kotlinx.coroutines.delay(500)
                }
            }
        }
        viewModelScope.launch {
            sync.map { it.account?.accountId }.distinctUntilChanged().collect { account ->
                workRequestsAllowed.value = false
                if (account != null) workRequestsAllowed.value = withContext(Dispatchers.IO) { workRequests.capabilities() }
            }
        }
    }
    private val _vaultLabel = MutableStateFlow(graph.initialVaultLabel)
    val vaultLabel = _vaultLabel.asStateFlow()
    val canvasToken = MutableStateFlow(0)
    val glyphSamples = MutableStateFlow<List<GlyphSample>>(emptyList())
    /** Completes when the saved letter samples are loaded: an edit before that would write over them. */
    private val glyphLoaded = kotlinx.coroutines.CompletableDeferred<Unit>()
    private val glyphMutex = Mutex()

    /**
     * Changes the letter samples and saves the library, one edit at a time and only after the stored samples are loaded
     * (an edit made first used to replace the library with just itself, and two quick edits could write out of order).
     */
    suspend fun editGlyphLibrary(change: (List<GlyphSample>) -> List<GlyphSample>) {
        glyphLoaded.await()
        glyphMutex.withLock {
            val next = change(glyphSamples.value)
            glyphSamples.value = next
            withContext(Dispatchers.IO) { graph.writeGlyphLibrary(if (next.isEmpty()) "" else encodeGlyphLibrary(next)) }
        }
        graph.handwritingLearning.request()
    }
    /** Handwriting recognition, math solver and checker, the invisible transcript (RecognitionController). */
    val recognition by lazy { RecognitionController(this, graph, viewModelScope) }
    val textHandOpen = MutableStateFlow(false)
    val handwritingLearning get() = graph.handwritingLearning.state
    fun setHandwritingLearning(enabled: Boolean) = graph.handwritingLearning.setEnabled(enabled)
    val noteStandardStatus = MutableStateFlow<String?>(null)
    val noteStandardBusy = MutableStateFlow(false)
    private val glyphImportRequests = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val glyphImports = glyphImportRequests.asSharedFlow()
    private val oneNoteImportRequests = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val oneNoteImports = oneNoteImportRequests.asSharedFlow()
    private val addonImportRequests = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val addonImports = addonImportRequests.asSharedFlow()
    private var saveJob: Job? = null
    private val autosaveLimit = AutosaveLimit(android.os.SystemClock::elapsedRealtime)
    private val splitAutosaveLimit = AutosaveLimit(android.os.SystemClock::elapsedRealtime)
    /** The save-failure toast currently owed to the user; cleared when a retry writes the note. */
    private var saveErrorNotice: String? = null
    /** The start (tree, restored note, tag index, sync engine) has run through; tests wait for it. */
    @Volatile
    @androidx.annotation.VisibleForTesting
    internal var startupFinished = false
        private set
    /** The latest [openPath]; tests wait for it instead of sleeping. */
    @Volatile
    @androidx.annotation.VisibleForTesting
    internal var openJob: Job? = null
    private var editRevision = 0
    private var dirty = false
    private val saveMutex = Mutex()
    private val worksheetBoxMutex = Mutex()
    /** The newest text per box stays here until written. An older queued write must never clear a newer edit. */
    private class BoxEdit(val box: ch.fasrv.fanotes.desk.WorksheetBox)
    private val pendingBoxText = java.util.concurrent.ConcurrentHashMap<Pair<String, String>, BoxEdit>()

    init {
        val pen = ch.fasrv.fanotes.desk.penSettings(graph.readDesk())
        style.value = style.value.copy(
            baseWidth = pen.width,
            pressureEnabled = pen.pressure,
            color = pen.color,
            colorEffect = ch.fasrv.fanotes.ink.normalizeInkEffect(graph.readDesk()["ink-effect"]),
        )
        synchronized(graph.remoteListeners) { graph.remoteListeners += remoteListener }
        viewModelScope.launch {
            val load = withContext(Dispatchers.IO) {
                runCatching { graph.loadGlyphLibrary() }.getOrDefault(ch.fasrv.fanotes.ink.GlyphLibraryLoad(emptyList()))
            }
            glyphSamples.value = load.samples
            glyphLoaded.complete(Unit)
            load.keptAside?.let { message.value = "Die gespeicherten Schriftzeichen waren beschädigt. Die Datei wurde als ${it.name} beiseitegelegt." }
        }

        // Dispatched (not Main.immediate): this start must not run inside the constructor. A fast vault read would let it
        // reach properties declared further down while they are still null (folderColors, newPaths, the split state).
        viewModelScope.launch(Dispatchers.Main) {
            // The chosen folder lost its permission: say so instead of silently showing the tablet's vault (B-17).
            if (graph.vaultPermissionLost) message.value = VAULT_PERMISSION_LOST_NOTICE
            // A save the process was killed in leaves a truncated document and the full bytes in the write journal:
            // complete it before the remembered note is read (and before an early save could replace the record).
            withContext(vaultIo) { runCatching { graph.vault.settleInterruptedWrites() } }
            loadTree()
            if (treeLoaded && tree.value.none { it.kind != NoteKind.FOLDER }) {
                val path = withContext(Dispatchers.IO) {
                    runCatching { graph.store.createMarkdown("", "Welcome") }.getOrNull()
                }
                if (path != null) {
                    val english = runCatching {
                        ch.fasrv.fanotes.desk.resolveUiLanguage(graph.readDesk()["ui-language"], listOf(java.util.Locale.getDefault().toLanguageTag())) == "en"
                    }.getOrDefault(false)
                    val welcome = if (english) "# Welcome\n\nThe pen writes. One finger scrolls, two fingers zoom, and a swipe switches the note.\n"
                    else "# Willkommen\n\nDer Stift schreibt. Ein Finger blättert, zwei Finger zoomen, und ein Wisch wechselt die Notiz.\n"
                    withContext(Dispatchers.IO) {
                        runCatching {
                            val note = graph.store.readNote(path)
                            graph.store.save(note, note.document, welcome)
                        }
                    }
                    loadTree()
                }
            }
            // A note the user opened meanwhile stays in front: the remembered tabs only come back beside it.
            if (!restoreWorkspace(yieldToUser = true)) openRestoredNote(yieldToUser = true)
            // Edits of the lists that were not saved when the app ended.
            for (copy in listOf(homeworkCopy, calendarCopy)) managedNoteMutex.withLock { saveWaiting(copy) }
            refreshTagIndex()
            graph.engine.start()
            // Photos an earlier run could not store.
            storeWaitingPhotos()
        }.invokeOnCompletion { startupFinished = true }
        viewModelScope.launch {
            // Only a changed note or a changed set of picture sources reloads the pictures: typing text decodes nothing (A-29).
            // The search for them reads the whole text: for a large note not on the main thread, and not once for every key.
            combine(open, markdown) { note, text -> note to text }
                .conflate()
                .map { (note, text) ->
                    note to if (ch.fasrv.fanotes.desk.isLargeNote(text.length)) withContext(Dispatchers.Default) { paperImageSourceKey(text) } else paperImageSourceKey(text)
                }
                .distinctUntilChanged { old, new -> old.first === new.first && old.second == new.second }
                .collect { reloadPaperImages() }
        }
    }

    /** Sync wrote or removed files: the open note, the split note and the task and calendar screens follow. */
    private suspend fun remoteFilesApplied(written: List<String>, removed: List<String>) {
        refreshTree()
        fun touches(paths: List<String>, path: String): Boolean {
            val famd = if (path.endsWith(".famd")) path else companionPath(path, ".famd")
            return path in paths || famd in paths
        }
        if (homeworkCopy.epoch > 0 && written.any { ch.fasrv.fanotes.vault.isManagedNotePath(it, ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH) }) loadHomework()
        if (calendarCopy.epoch > 0 && written.any { ch.fasrv.fanotes.vault.isManagedNotePath(it, ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH) }) loadCalendar()
        splitPath.value?.let { split ->
            if (!splitUnsaved.value && (splitNote != null || splitUnloaded.value?.path == split)) {
                when {
                    split in removed -> closeSplit()
                    touches(written, split) -> reloadSplit(split)
                }
            }
        }
        unloaded.value?.let { waiting ->
            // The missing handwriting may just have arrived.
            if (waiting.path in removed && !withContext(Dispatchers.IO) { runCatching { graph.vault.exists(waiting.path) }.getOrDefault(true) }) closeTab(waiting.path)
            else if (touches(written, waiting.path)) openPath(waiting.path, force = true, replacesChangedFile = true)
            return
        }
        val current = open.value ?: return
        if (dirty || session.livePoints.isNotEmpty()) {
            // The unsaved edit stays: its save notices the change on disk and goes to a conflict copy. A pen stroke
            // that is still being drawn counts as an edit: the reload would drop the buffer, and the stroke with it.
            return
        }
        if (current.path in removed && !withContext(Dispatchers.IO) { runCatching { graph.vault.exists(current.path) }.getOrDefault(true) }) {
            // Deleted or renamed on another device: the editor lets go of the note instead of writing it back (A-37).
            message.value = "„${current.title}“ wurde auf einem anderen Gerät gelöscht oder umbenannt."
            closeTab(current.path)
            return
        }
        if (touches(written, current.path)) openPath(current.path, force = true, replacesChangedFile = true)
    }

    private fun paperImageSourceKey(text: String): List<String> {
        imageSearch?.invoke(text)
        return if (text.isEmpty()) emptyList() else (ch.fasrv.fanotes.text.paperImageSources(text) + ch.fasrv.fanotes.study.studyImageRefs(text)).distinct()
    }

    /** For tests: hears of every search for pictures, on the thread that searches. */
    @Volatile internal var imageSearch: ((String) -> Unit)? = null

    private fun reloadPaperImages() {
        val ticket = ++paperImageTicket
        val path = shownPath().orEmpty()
        val text = markdown.value
        viewModelScope.launch {
            val next = withContext(Dispatchers.IO) { loadPaperImages(path, text) }
            if (ticket != paperImageTicket) {
                recycleBitmaps(next.values)
                return@launch
            }
            val previous = paperImages.value
            paperImages.value = next
            recycleBitmaps(previous.values.filter { it !in next.values })
        }
    }

    private fun reloadSplitPaperImages() {
        val ticket = ++splitImageTicket
        val path = splitPath.value.orEmpty()
        val text = if (path.isEmpty()) "" else splitMarkdown.value
        viewModelScope.launch {
            val next = withContext(Dispatchers.IO) { loadPaperImages(path, text) }
            if (ticket != splitImageTicket) {
                recycleBitmaps(next.values)
                return@launch
            }
            val previous = splitPaperImages.value
            splitPaperImages.value = next
            recycleBitmaps(previous.values.filter { it !in next.values })
        }
    }

    /** Pictures in the Schön preview, resolved beside the open note the same way the paper does. */
    fun syncPreviewImages(markdown: String) {
        val ticket = ++previewImageTicket
        val path = open.value?.path.orEmpty()
        val text = ch.fasrv.fanotes.desk.readingHtml(markdown)
        viewModelScope.launch {
            val next = withContext(Dispatchers.IO) { loadPaperImages(path, text) }
            if (ticket != previewImageTicket) {
                recycleBitmaps(next.values)
                return@launch
            }
            val previous = previewImages.value
            previewImages.value = next
            recycleBitmaps(previous.values.filter { it !in next.values })
        }
    }

    private fun loadPaperImages(path: String, text: String): Map<String, Bitmap> {
        if (path.isEmpty() || text.isEmpty()) return emptyMap()
        return (ch.fasrv.fanotes.text.paperImageSources(text) + ch.fasrv.fanotes.study.studyImageRefs(text)).distinct().mapNotNull { source ->
            val bytes = if (source.startsWith("data:image/")) {
                runCatching { android.util.Base64.decode(source.substringAfter("base64,"), android.util.Base64.DEFAULT) }.getOrNull()
            } else {
                ch.fasrv.fanotes.text.resolvePaperImagePaths(path, source)
                    .firstNotNullOfOrNull { candidate -> runCatching { graph.vault.read(candidate) }.getOrNull() }
            }
            val bitmap = bytes?.let { decodePaperImage(it) } ?: return@mapNotNull null
            source to bitmap
        }.toMap()
    }

    private fun recycleBitmaps(bitmaps: Iterable<Bitmap>) {
        bitmaps.forEach { bitmap -> if (!bitmap.isRecycled) bitmap.recycle() }
    }

    private fun decodePaperImage(bytes: ByteArray): Bitmap? {
        if (bytes.isEmpty() || bytes.size > 32 * 1024 * 1024) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (bounds.outWidth / sample > 1600 || bounds.outHeight / sample > 1600) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    }

    fun refreshTree() {
        viewModelScope.launch { loadTree() }
    }

    private suspend fun loadTree() {
        val turn = relocations.size
        val still = relocationsRunning.value == 0
        val watched = movedEntries.takeIf { listUndo.value != null }.orEmpty().map { it to it.now(relocations) }
        var gone = emptyList<MovedEntry>()
        val loaded = try {
            withContext(vaultIo) {
                val nodes = graph.store.tree()
                gone = watched.filter { (_, path) -> graph.noteGate.placeOf(graph.vault, path) == null }.map { it.first }
                nodes to readVaultMeta<Map<String, String>>(FOLDER_COLORS_PATH, emptyMap(), ::parseFolderColors)
            }
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: Exception) {
            // An unreachable vault folder (SD card removed, provider gone or offline) must not end the app: the
            // last tree stays, and the user is told where to choose the folder again.
            vaultUnreachable(error)
            return
        }
        vaultUnreachableNotice = null
        // Moved or renamed by the app while the list was read: that says nothing.
        if (still && relocationsRunning.value == 0 && relocations.size == turn) gone.forEach { it.lost = true }
        tree.value = loaded.first
        folderColors.value = loaded.second
        lastOwnTreeLoadMs = System.currentTimeMillis()
        treeLoaded = true
        lookAtPdfNames()
    }

    /** The notice about an unreachable vault folder, shown once until a tree loads again. */
    private var vaultUnreachableNotice: String? = null

    private fun vaultUnreachable(error: Exception) {
        if (vaultUnreachableNotice != null) return
        val notice = VAULT_UNREACHABLE_NOTICE
        vaultUnreachableNotice = notice
        graph.deviceJournal.vaultUnreachable(error)
        message.value = notice
    }

    /**
     * A vault metadata file (`.fanotes/…json`) for reading: missing or unreadable reads as [empty]. These files sync
     * between devices, so a truncated or hand-edited copy, or another client's format, must never stop the app.
     */
    private fun <T> readVaultMeta(path: String, empty: T, parse: (String) -> T): T {
        val raw = runCatching { graph.vault.read(path) }.getOrNull() ?: return empty
        return parseVaultMetaOrNull(raw.decodeToString(), parse) ?: empty
    }

    /**
     * A vault metadata file that is about to be rewritten: missing reads as [empty]; a file that exists but cannot be
     * parsed throws [UnreadableVaultFileException], so the caller leaves it alone instead of replacing it.
     */
    private fun <T> readVaultMetaForWrite(path: String, empty: T, parse: (String) -> T): T {
        val raw = graph.vault.read(path) ?: return empty
        return parseVaultMetaOrNull(raw.decodeToString(), parse) ?: throw UnreadableVaultFileException(path)
    }

    private val folderColorsMutex = Mutex()

    /**
     * Changes the folder colours on disk: one writer at a time, from what the file holds now (a synced newer copy is
     * kept). A file that exists but cannot be read is left alone, not replaced by a near-empty map (data loss), and the
     * user is told. Returns the colours to show.
     */
    private suspend fun changeFolderColors(change: (Map<String, String>) -> Map<String, String>): Map<String, String> =
        folderColorsMutex.withLock {
            val result = withContext(Dispatchers.IO) {
                try {
                    val base = readVaultMetaForWrite(FOLDER_COLORS_PATH, emptyMap(), ::parseFolderColors)
                    val next = runCatching { change(base) }.getOrDefault(base)
                    if (next != base) graph.vault.write(FOLDER_COLORS_PATH, serializeFolderColors(next).encodeToByteArray())
                    next
                } catch (_: UnreadableVaultFileException) {
                    null
                }
            }
            if (result == null) {
                message.value = "Die Ordnerfarben konnten nicht gelesen werden und bleiben unverändert."
                folderColors.value
            } else {
                folderColors.value = result
                result
            }
        }

    /** Files that arrived from outside (Files app, another sync tool) and were not opened yet. */
    val newPaths = MutableStateFlow<Set<String>>(emptySet())
    private var lastOwnTreeLoadMs = 0L
    private var treeLoaded = false
    private val rescanMutex = Mutex()
    val rescanPolicy = ch.fasrv.fanotes.vault.RescanPolicy()

    /**
     * Cheap rescan for resume and the foreground timer. Replaces only the tree state, so an
     * open note and its unsaved edits are never reloaded.
     */
    fun rescanTree() {
        viewModelScope.launch {
            if (!treeLoaded || !rescanMutex.tryLock()) return@launch
            try {
                val startedAt = android.os.SystemClock.elapsedRealtime()
                val loaded = withContext(Dispatchers.IO) {
                    runCatching { graph.store.tree() }.getOrNull()
                }
                rescanPolicy.record(android.os.SystemClock.elapsedRealtime() - startedAt)
                if (loaded == null) return@launch
                val change = ch.fasrv.fanotes.vault.diffTrees(tree.value, loaded)
                if (change.isEmpty) return@launch
                val own = System.currentTimeMillis() - lastOwnTreeLoadMs < 4000
                tree.value = loaded
                val marks = ch.fasrv.fanotes.vault.updateArrivals(newPaths.value, change, loaded, open.value?.path, own)
                newPaths.value = marks
                if (!own) {
                    val arrived = change.added.filter { it in marks }
                    ch.fasrv.fanotes.vault.arrivalMessage(arrived)?.let { message.value = it }
                }
            } finally {
                rescanMutex.unlock()
            }
        }
    }

    private suspend fun refreshTagIndex() {
        val nodes = tree.value
        tagIndex.value = withContext(Dispatchers.IO) { indexTags(nodes) }
    }

    private fun indexTags(nodes: List<VaultNode>): Map<String, List<String>> {
        val index = linkedMapOf<String, List<String>>()
        fun walk(list: List<VaultNode>) {
            for (node in list) {
                if (node.kind == NoteKind.FOLDER) walk(node.children)
                else {
                    val tags = runCatching { parseNoteTags(graph.store.peekNote(node.path).markdown) }.getOrDefault(emptyList())
                    if (tags.isNotEmpty()) index[node.path] = tags
                }
            }
        }
        walk(nodes)
        return index
    }

    private fun rememberTags(path: String, content: String) {
        val tags = parseNoteTags(content)
        tagIndex.value = if (tags.isEmpty()) tagIndex.value - path else tagIndex.value + (path to tags)
    }

    fun toggleTagFilter(tag: String) {
        val wanted = ch.fasrv.fanotes.desk.normalizeTag(tag)
        tagFilter.value = if (tagFilter.value == wanted || wanted.isEmpty()) null else wanted
    }

    private var openGeneration = 0

    /** The note the user chose last while it is read, with its [openGeneration]. A reload of the shown note is none. */
    private var chosenNote: Pair<Int, String>? = null
    /** New notes that are being made and open next. */
    private var notesInTheMaking = 0
    /** How often the user asked for a note. */
    internal var notesAsked = 0
        private set

    /** Whether the main view still shows the note before the one the user asked for: what is typed now is not for it. */
    internal fun anotherNoteOpens(): Boolean =
        notesInTheMaking > 0 || chosenNote?.let { (generation, path) -> generation == openGeneration && path != shownPath() } == true

    /**
     * The note that what is typed now is for, with the turn it was asked for in: another one after every choice, reload or change of
     * the folder. The chosen one while it opens, then the shown one. None while a new note is made: it has no name yet.
     */
    internal fun typedFor(): Pair<Int, String>? =
        if (notesInTheMaking > 0) null
        else chosenNote?.takeIf { it.first == openGeneration } ?: open.value?.path?.let { openGeneration to it }

    /** From the change of the folder until its remembered tabs are read (see [switchVaultTo]). */
    private var adoptingFolder = false

    /** The note in the main view, with or without its handwriting. */
    private fun shownPath(): String? = open.value?.path ?: unloaded.value?.path

    private class ReadNote(val note: OpenNote, val missing: InkMissing?)

    /** Reads [path] for a pane, [shown] when that pane shows it already. Throws when there is nothing to show. */
    private fun readForPane(path: String, shown: Boolean): ReadNote {
        fun read(): OpenNote? = try { graph.store.readNote(path) } catch (_: OutOfMemoryError) { null }
        try {
            var note = read()
            if (note == null || note.inkTooLarge) {
                // The free heap counts memory that only waits to be cleaned up as used: clean up once, then ask again.
                note = null
                Runtime.getRuntime().gc()
                note = read()
            }
            if (note == null) return ReadNote(textOnly(path), InkMissing.TOO_LARGE)
            return ReadNote(note, note.inkHeld?.let(InkMissing::of) ?: if (note.inkTooLarge) InkMissing.TOO_LARGE else if (note.inkPending) InkMissing.PENDING else null)
        } catch (error: Exception) {
            // A page that is shown stays when its storage does not answer; a damaged file can no longer be saved to.
            val damaged = error is ch.fasrv.fanotes.famd.FamdCorruptException
            if (error is kotlinx.coroutines.CancellationException || (shown && !damaged)) throw error
            if (!runCatching { graph.vault.exists(path) }.getOrDefault(false)) throw error
            return ReadNote(runCatching { textOnly(path) }.getOrElse { throw error }, InkMissing.UNREADABLE)
        }
    }

    /** What can be read of [path] without its handwriting. Never saved. */
    private fun textOnly(path: String): OpenNote {
        val fanote = ch.fasrv.fanotes.vault.isFanotePath(path)
        val kind = flatNotes().find { it.path == path }?.kind?.takeIf { it.isNote }
            ?: if (path.endsWith(".pdf", ignoreCase = true)) NoteKind.PDF else NoteKind.MARKDOWN
        val text = when {
            fanote -> ch.fasrv.fanotes.vault.fanoteNoteText(graph.vault, path)
            path.endsWith(".pdf", ignoreCase = true) || path.endsWith(".famd") -> null
            else -> graph.vault.readHead(path, 1024 * 1024)?.bytes?.decodeToString()
        }
        val body = ch.fasrv.fanotes.famd.stripFamdPayload(text.orEmpty())
        val title = ch.fasrv.fanotes.vault.titleOf(path)
        return OpenNote(path, kind, title, body, newInkDocument(title, "dots", isoNow()), JsonValue.Obj(), ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown(body), "", inkTooLarge = true)
    }

    /** Shows [note] without its handwriting. The work on the note before it has been saved. */
    private suspend fun showUnloaded(note: OpenNote, missing: InkMissing, fromHistory: NoteTrail?, headingAnchor: String?) {
        stopStudyTimer()
        editorMenu.value = null
        noteTextFieldBase = null
        noteTextFieldFocus.value = null
        unloaded.value = UnloadedNote(note.path, note.title, note.kind, missing)
        turnPage()
        open.value = null
        keptAway = null
        workCopy = WorkCopy()
        session.replace(note.document)
        markdown.value = note.markdown
        foldedHeadings.value = emptySet()
        dirty = false
        unsaved.value = false
        savePhase.value = "saved"
        graph.busy.clear(EDITOR_BUSY_OWNER)
        publishOpenNotes()
        jumpToHeading(note.markdown, headingAnchor)
        rememberTab(note.path)
        refreshOverlays()
        canvasToken.value += 1
        showList.value = false
        if (fromHistory == null) noteTrail.value = visitNote(noteTrail.value, note.path)
        rememberLastOpen(note.path)
        revealFolders(note.path)
        persistWorkspace()
        loadBackdrop(note)
    }

    /** "Load again" on a note without its handwriting. */
    fun loadUnloadedAgain() {
        unloaded.value?.let { openPath(it.path, force = true) }
    }

    fun loadSplitAgain() {
        splitPath.value?.let { loadSplit(it, reload = true) }
    }

    /** Nothing changes on a page whose handwriting is not loaded: whatever was put on it is taken off and said. */
    private fun refusedOnUnloaded(): Boolean {
        if (unloaded.value == null) return false
        if (session.document.strokes.isNotEmpty()) {
            session.replace(session.document.copy(strokes = emptyList()))
            canvasToken.value += 1
        }
        penRefused()
        return true
    }

    /** A stroke or edit was meant for a page without its handwriting: why it is not taken. */
    fun penRefused() { unloaded.value?.let { message.value = it.missing.refusal } }
    fun splitPenRefused() { splitUnloaded.value?.takeIf { it.path == splitPath.value }?.let { message.value = it.missing.refusal } }

    /** "Give the PDF its own name" (FANOTE_FORMAT.md 11.6): a free one, and only after the tap. */
    fun givePdfItsOwnName(path: String) {
        viewModelScope.launch {
            val title = try {
                withContext(Dispatchers.IO) { graph.store.pdfOwnTitle(path) }
            } catch (error: Exception) {
                entryNotChanged(error, "Umbenennen ist fehlgeschlagen.")
                return@launch
            }
            rename(path, title)
        }
    }

    /** Whose the `.famd` of a shown PDF is can have changed with any file of its name: the page then shows or loses its handwriting. */
    private suspend fun lookAtPdfNames() {
        fun pdf(path: String?) = path?.endsWith(".pdf", ignoreCase = true) == true
        if (!pdf(open.value?.path) && !pdf(unloaded.value?.path) && !pdf(splitPath.value)) return
        val beside = withContext(Dispatchers.Default) { ch.fasrv.fanotes.vault.pdfsBesideNotes(flatNotes().map { it.path }) }
        suspend fun changed(shown: OpenNote?, waiting: UnloadedNote?): Boolean {
            val path = waiting?.takeIf { it.kind == NoteKind.PDF && (it.missing.needsOwnName || it.missing == InkMissing.NAME_ARRIVING) }?.path
                ?: shown?.path?.takeIf { it in beside } ?: return false
            return withContext(Dispatchers.IO) {
                runCatching {
                    // A page that shows its handwriting is asked by the files that are here, as its save does.
                    val held = ch.fasrv.fanotes.vault.pdfInkHeld(graph.vault, path, if (waiting != null) graph.awaitedPaths() else emptyList())
                    graph.vault.exists(path) && held?.let(InkMissing::of) != waiting?.missing
                }.getOrDefault(false)
            }
        }
        // Unsaved work stays on the page: its save finds the same answer and puts it into a copy.
        val main = unloaded.value
        val note = open.value
        if (changed(note, main) && unloaded.value === main && open.value === note && !dirty && session.livePoints.isEmpty()) {
            (main?.path ?: note?.path)?.let { openPath(it, force = true, replacesChangedFile = true) }
        }
        val split = splitPath.value
        val left = splitUnloaded.value?.takeIf { it.path == split }
        val kept = splitNote
        if (split != null && changed(kept, left) && splitPath.value == split && splitNote === kept && !splitUnsaved.value && splitSession.livePoints.isEmpty()) reloadSplit(split)
    }

    /**
     * The user opened a note (a tap, a search hit, a link, a new note) since this screen was made. The start restores
     * the remembered tabs only after the tree is read; by then the user's choice wins and is never replaced.
     */
    private var userOpenedNote = false

    /**
     * [force] reloads even when the note is already open. [replacesChangedFile] is set only by reloads that follow an
     * external change of the file (sync, conflict resolution, a move): they must not save the editor state first.
     */
    fun openPath(
        path: String,
        force: Boolean = false,
        fromHistory: NoteTrail? = null,
        headingAnchor: String? = null,
        replacesChangedFile: Boolean = false,
        restoring: Boolean = false,
    ) {
        // A reload of the shown note is no choice of the user; the start's own restore is none either.
        if (!restoring && !replacesChangedFile) userOpenedNote = true
        if (ch.fasrv.fanotes.vault.StoryFiles.isStoryFolder(path)) {
            openStory(path)
            return
        }
        val generation = ++openGeneration
        chosenNote = if (replacesChangedFile || restoring) null else generation to path
        if (chosenNote != null) notesAsked += 1
        val home = graph.vaultId
        val askedAt = android.os.SystemClock.elapsedRealtime()
        // From before the read until the editor shows the note: the conversion does not take its files in between.
        val hold = graph.noteGate.hold(editorFiles(path))
        openJob = viewModelScope.launch {
            try {
                if (splitNote != null && swappedSplit(open.value?.path, splitPath.value)?.first == path) {
                    swapSplitNow()
                    jumpToHeading(markdown.value, headingAnchor)
                    return@launch
                }
                if (splitPath.value == path && (splitNote == null || unloaded.value != null)) {
                    // One of the panes has no handwriting to swap: the note moves over to the main view.
                    if (!leaveSplit() || graph.vaultId != home) return@launch
                    letGoOfSplit()
                }
                // A reload of the same note (sync, history) keeps the timer; moving to another note stops it.
                if (open.value?.path != path) stopStudyTimer()
                val saves = ch.fasrv.fanotes.desk.savesBeforeOpen(replacesChangedFile)
                // The same note again is only read once its work is in the file: a recovery copy would be left behind.
                if (saves) if (open.value?.path == path) saveNow() else saveToLeave()
                finishSheetEdits()
                val leaving = open.value?.path
                val revision = editRevision
                val read = withContext(noteIo) { hold.take(); readForPane(path, shown = leaving == path) }
                val note = if (read.missing == null) sheetsStay(read.note) else read.note
                if (generation != openGeneration) return@launch
                if (ch.fasrv.fanotes.vault.isFanotePath(note.path) && !ch.fasrv.fanotes.vault.isFanotePath(path)) {
                    // The note was converted to `.fanote`: open it under its new name.
                    openPath(note.path, force, fromHistory, headingAnchor, replacesChangedFile, restoring)
                    return@launch
                }
                awaitPenUp(session, ::inkEdited)
                if (generation != openGeneration) return@launch
                if (leaving == note.path && open.value?.path == leaving && (dirty || editRevision != revision)) {
                    // The shown note was opened again and worked on while it was read: the page is newer than what was
                    // read, also when an autosave has written that work since. It stays. Had another device changed the file,
                    // the save finds that out, puts this work into a conflict copy and shows the file.
                    jumpToHeading(markdown.value, headingAnchor)
                    showList.value = false
                    rememberLastOpen(path)
                    return@launch
                }
                // Ink or text that arrived while the note was read belongs to the note still shown (A-9, A-10).
                var rounds = 0
                while ((dirty || sheetWrites > 0 || pendingBoxText.isNotEmpty()) && leaving != null && open.value?.path == leaving) {
                    if (++rounds > SAVE_ROUNDS) return@launch
                    // A reload of a changed file (sync, a move): the new edit stays in the editor, and its save goes to
                    // a conflict copy or the moved path instead of being replaced by the file just read.
                    if (!saves) return@launch
                    if (leaving == path) {
                        saveNow()
                        finishSheetEdits()
                    } else saveToLeave()
                    awaitPenUp(session, ::inkEdited)
                    if (generation != openGeneration) return@launch
                }
                if (read.missing != null) {
                    graph.deviceJournal.openFailed(path, IllegalStateException("handwriting ${read.missing}"))
                    showUnloaded(note, read.missing, fromHistory, headingAnchor)
                    return@launch
                }
                noteTextFieldBase = path to ch.fasrv.fanotes.desk.parseNoteTextFields(note.payload.array("textFields"))
                // PDF panels (outline, pages, search) belong to their PDF: another note starts without them.
                if (open.value?.path != path && editorMenu.value?.startsWith("pdf-") == true) editorMenu.value = null
                turnPage()
                session.replace(note.document)
                // Here, not after the loading below: a text box the user opens meanwhile stays open.
                noteTextFieldFocus.value = null
                open.value = noteOpened(note)
                unloaded.value = null
                keptAway = null
                workCopy = WorkCopy()
                publishOpenNotes()
                hold.release()
                recognition.pageOpened()
                markdown.value = note.markdown
                spellingLanguage.value = "unknown"
                foldedHeadings.value = foldsForSections(note.markdown, note.document)
                jumpToHeading(note.markdown, headingAnchor)
                rememberTags(path, note.markdown)
                refreshBacklinks(path)
                rememberTab(path)
                refreshOverlays()
                style.value = style.value.copy()
                showList.value = false
                // The note is on screen and editable while its backdrop loads: an edit made meanwhile stays unsaved.
                val shownRevision = editRevision
                loadBackdrop(note)
                // Another folder is open by now: this note is none of its tabs, and the page there may hold work already.
                if (graph.vaultId != home) return@launch
                refreshBook(note)
                if (fromHistory == null) noteTrail.value = visitNote(noteTrail.value, path)
                rememberLastOpen(path)
                revealFolders(path)
                if (generation == openGeneration && editRevision == shownRevision) {
                    dirty = false
                    unsaved.value = false
                    savePhase.value = "saved"
                }
                persistWorkspace()
                recordBug("note", path)
                graph.deviceJournal.opened(path, android.os.SystemClock.elapsedRealtime() - askedAt)
                if (generation == openGeneration && open.value?.path == path) resumeStudyTimer(path)
            } catch (error: Exception) {
                if (error !is kotlinx.coroutines.CancellationException) graph.deviceJournal.openFailed(path, error)
                if (graph.vaultId != home) return@launch
                if (generation == openGeneration && fromHistory != null) noteTrail.value = fromHistory
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Notiz konnte nicht geöffnet werden.")
            } finally {
                hold.release()
                if (chosenNote?.first == generation) chosenNote = null
                stayWithKept()
            }
        }
    }

    /**
     * The stroke under the pen belongs to the note that is shown: another one waits for its end. After a long time the
     * stroke is ended as it is and kept ([edited] marks its note as changed).
     */
    private suspend fun awaitPenUp(ink: ch.fasrv.fanotes.ink.InkSession, edited: () -> Unit) {
        var waited = 0L
        while ((ink.livePoints.isNotEmpty() || ink.erasing) && waited < PEN_UP_WAIT_MS) {
            kotlinx.coroutines.delay(PEN_UP_STEP_MS)
            waited += PEN_UP_STEP_MS
        }
        // An eraser whose end never came: what it took stays taken, and nothing waits for it again.
        if (ink.erasing) ink.endErase()
        if (ink.livePoints.isEmpty()) return
        val stays = !ink.fixedSheet && if (ink === splitSession) splitHasSheet() else noteHasSheet()
        if (ink.endStrokeOnThePaper(style.value, isoNow(), stays).isNotEmpty()) edited()
    }

    /** The open note names a sheet or picture; in the second pane: [splitHasSheet]. */
    internal fun noteHasSheet() = open.value?.let { it.kind != NoteKind.PDF && it.worksheets.isNotEmpty() } == true
    internal fun splitHasSheet() = splitNote?.let { it.kind != NoteKind.PDF && it.worksheets.isNotEmpty() } == true

    fun pageGrew(prevWidth: Double, prevHeight: Double, nextWidth: Double, nextHeight: Double, padX: Double, padY: Double) {
        if (prevWidth == nextWidth && prevHeight == nextHeight && padX == 0.0 && padY == 0.0) return
        // Also beside a sheet or picture. A PDF note's boxes and links lie on its pages.
        if (open.value?.kind != NoteKind.PDF) {
            val source = open.value
            if (source != null && (noteLinks.value.isNotEmpty() || noteTextFields.value.isNotEmpty())) {
                val payload = (source.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
                if (noteLinks.value.isNotEmpty()) {
                    val moved = noteLinks.value.map { link ->
                        link.copy(
                            x = keepMarkOnPage(link.x, prevWidth, nextWidth, padX),
                            y = keepMarkOnPage(link.y, prevHeight, nextHeight, padY),
                        )
                    }
                    payload.put("noteLinks", ch.fasrv.fanotes.desk.noteLinksJson(moved))
                    noteLinks.value = moved
                }
                if (noteTextFields.value.isNotEmpty()) {
                    val moved = ch.fasrv.fanotes.desk.noteTextFieldsAfterOriginGrow(
                        noteTextFields.value,
                        prevWidth,
                        prevHeight,
                        nextWidth,
                        nextHeight,
                        padX,
                        padY,
                    )
                    if (moved !== noteTextFields.value) {
                        payload.put("textFields", ch.fasrv.fanotes.desk.noteTextFieldsJson(moved))
                        noteTextFields.value = moved
                    }
                }
                open.value = source.copy(payload = payload)
            }
            if (source != null && studyAnnotations.value.isNotEmpty()) {
                val moved = ch.fasrv.fanotes.study.studyAfterSheetGrow(studyAnnotations.value, prevWidth, prevHeight, nextWidth, nextHeight, padX, padY)
                if (moved !== studyAnnotations.value) {
                    val current = open.value ?: source
                    open.value = current.copy(payload = ch.fasrv.fanotes.study.writeStudyAnnotations(current.payload, moved))
                    studyAnnotations.value = moved
                }
            }
        }
        noteChanged()
    }

    /**
     * True from onPause until onResume. An edit that lands in that time (a pen stroke the system cancels as the window
     * goes away) is saved at once: the process may be killed before an autosave delay has passed.
     */
    private var inBackground = false

    /** MainActivity.onResume: the autosave delay applies again. */
    fun appResumed() { inBackground = false }

    private var inkEditUndo = false
    private var inkEditRedo = false
    private var inkEditToken = -1

    /**
     * A pen stroke or an eraser frame: [noteChanged] without the canvas refresh. The ink view has already repainted what
     * it changed; refreshing dropped every cached tile and recomposed the screen once per stroke and per eraser frame.
     * The token still moves when the undo or redo availability changes, so the toolbar buttons follow.
     */
    fun inkEdited() {
        val undo = canUndo
        val redo = canRedo
        // Any other bump (undo, a save, a text edit) may have shown the buttons in a state this cache never saw.
        val refresh = undo != inkEditUndo || redo != inkEditRedo || canvasToken.value != inkEditToken
        inkEditUndo = undo
        inkEditRedo = redo
        noteChanged(refresh)
        inkEditToken = canvasToken.value
    }

    fun noteChanged(refreshCanvas: Boolean = true) {
        if (refusedOnUnloaded()) return
        // Whatever waited before was saved or dropped.
        if (!dirty) autosaveLimit.taken()
        val waitMs = autosaveLimit.changed(ch.fasrv.fanotes.desk.editorMetrics(deskSettings.value).autosaveMs)
        dirty = true
        unsaved.value = true
        editRevision += 1
        // Text from the on-screen keyboard reaches no event of the activity.
        graph.quiet.touched()
        recognition.pauseReading()
        if (refreshCanvas) canvasToken.value += 1
        publishBusy()
        saveJob?.cancel()
        saveJob = viewModelScope.launch {
            if (!inBackground) kotlinx.coroutines.delay(waitMs)
            var attempt = 0
            while (true) {
                try {
                    // A newer edit cancels only the wait. A save that has started finishes, bookkeeping included: a
                    // cancelled write would keep running on IO next to the next one, and the editor would not learn
                    // what it left on disk (A-11).
                    withContext(kotlinx.coroutines.NonCancellable) { save(untilUnchanged = false) }
                    saveErrorNotice?.let { if (message.value == it) message.value = null }
                    saveErrorNotice = null
                    return@launch
                } catch (error: kotlinx.coroutines.CancellationException) {
                    throw error
                } catch (error: Exception) {
                    // Short localized text without raw paths; the toast is shown once, the status
                    // chip stays on "Speicherfehler" until a retry writes the note.
                    if (saveErrorNotice == null) {
                        val notice = ch.fasrv.fanotes.desk.friendlyFileError(error, SAVE_FAILED_NOTICE)
                        saveErrorNotice = notice
                        message.value = notice
                    }
                }
                kotlinx.coroutines.delay(ch.fasrv.fanotes.desk.saveRetryDelayMs(attempt))
                attempt += 1
            }
        }
    }

    private fun withDwell(note: OpenNote): OpenNote {
        if (openedAtMs <= 0L) return note
        val now = System.currentTimeMillis()
        val elapsed = (now - openedAtMs).coerceAtLeast(0)
        openedAtMs = now
        val stats = parsePageStats(note.payload.obj("pageStats"), now)
        val weekday = java.time.Instant.ofEpochMilli(now).atZone(java.time.ZoneId.systemDefault()).dayOfWeek.value % 7
        val payload = (note.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
        payload.put("pageStats", mergePageStats(note.payload.obj("pageStats"), ch.fasrv.fanotes.desk.addDwell(stats, elapsed, weekday)))
        return note.copy(payload = payload)
    }

    private fun noteOpened(note: OpenNote): OpenNote {
        val now = System.currentTimeMillis()
        openedAtMs = now
        lastTypedAtMs = null
        lastStrokeEndedAtMs = null
        if (studyTimer.value?.path != note.path) {
            studyTimerJob?.cancel()
            studyTimer.value = null
        }
        autoScannedPath = null
        studyDetectionAvailable.value = true
        pdfSearchNoticePath = null
        studyEdit.value = null
        pdfSearchJob?.cancel()
        pdfSearchQuery.value = ""
        pdfSearchHits.value = emptyList()
        pdfSearchIndex.value = 0
        pdfSearchBusy.value = false
        pdfTextCache = null
        clearPdfThumbs()
        pdfPassword = ""
        pdfNeedsPassword.value = false
        pdfPasswordRejected.value = false
        noteSearchQuery.value = ""
        noteSearchHits.value = emptyList()
        noteSearchIndex.value = 0
        noteSearchSelection = null
        noteSearchCaseSensitive.value = false
        noteSearchRegexp.value = false
        noteSearchWholeWord.value = false
        gotoLineInput.value = null
        showGotoLine.value = false
        val stats = openPageStats(parsePageStats(note.payload.obj("pageStats"), now), now)
        val payload = (note.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
        // The stamp marks where this note's history ends and the account statistics take over (AccountStats.kt).
        payload.put("pageStats", ch.fasrv.fanotes.desk.stampAccounted(mergePageStats(note.payload.obj("pageStats"), stats), wordsFromDocument = true))
        return note.copy(payload = payload)
    }

    val pdfSearchQuery = MutableStateFlow("")
    val pdfSearchHits = MutableStateFlow<List<ch.fasrv.fanotes.desk.PdfSearchHit>>(emptyList())
    val pdfSearchIndex = MutableStateFlow(0)
    val pdfSearchBusy = MutableStateFlow(false)
    val pdfNeedsPassword = MutableStateFlow(false)
    val pdfPasswordRejected = MutableStateFlow(false)
    private var pdfPassword: String = ""
    val bookPasswordRejected = MutableStateFlow(false)
    private val bookPasswords = mutableMapOf<String, String>()
    private var pdfSearchJob: kotlinx.coroutines.Job? = null
    /** The text read of the open PDF: its path, how many pages were read and what came of it. */
    private var pdfTextCache: Triple<String, Int, ch.fasrv.fanotes.study.PdfTextSnapshot>? = null
    private var pdfSearchNoticePath: String? = null
    private var pdfSearchFrom = 1

    /** Desktop PDF find: German case fold, excerpts, at most 400 hits, then jump to the page. */
    fun updatePdfSearch(query: String) {
        // Looking a word up starts at the page being read; while it is typed, at the page where that began.
        val shown = pdfSearchHits.value.getOrNull(pdfSearchIndex.value)?.page
        if (pdfSearchQuery.value.isBlank() || (shown != null && shown != pdfThumbPage.value)) pdfSearchFrom = pdfThumbPage.value
        pdfSearchQuery.value = query
        pdfSearchJob?.cancel()
        if (query.trim().isEmpty()) {
            pdfSearchHits.value = emptyList()
            pdfSearchIndex.value = 0
            pdfSearchBusy.value = false
            return
        }
        val note = open.value
        if (note == null || note.kind != NoteKind.PDF) return
        pdfSearchJob = viewModelScope.launch {
            pdfSearchBusy.value = true
            kotlinx.coroutines.delay(180)
            val snapshot = withContext(Dispatchers.IO) { pdfTextSnapshot(note.path, ch.fasrv.fanotes.desk.PDF_SEARCH_PAGE_CAP) }
            if (pdfSearchQuery.value.trim() != query.trim()) return@launch
            explainPdfSearch(note.path, snapshot?.let { ch.fasrv.fanotes.study.pdfTextProblem(it, ch.fasrv.fanotes.desk.PDF_SEARCH_PAGE_CAP) } ?: ch.fasrv.fanotes.study.PdfTextProblem.UNREADABLE)
            val pages = snapshot?.let { ch.fasrv.fanotes.study.searchPageTexts(it, ch.fasrv.fanotes.desk.PDF_SEARCH_PAGE_CAP) }.orEmpty()
            val hits = ch.fasrv.fanotes.desk.searchPdfPages(pages, query)
            pdfSearchHits.value = hits
            pdfSearchIndex.value = ch.fasrv.fanotes.desk.firstPdfHitFrom(hits, pdfSearchFrom)
            pdfSearchBusy.value = false
            hits.getOrNull(pdfSearchIndex.value)?.let { revealPdfPage(it.page) }
        }
    }

    fun stepPdfSearch(direction: Int) {
        val hits = pdfSearchHits.value
        if (hits.isEmpty() || (direction != 1 && direction != -1)) return
        val next = (pdfSearchIndex.value + direction).mod(hits.size)
        showPdfSearchHit(next)
    }

    fun showPdfSearchHit(index: Int) {
        val hit = pdfSearchHits.value.getOrNull(index) ?: return
        pdfSearchIndex.value = index
        pdfSearchFrom = hit.page
        revealPdfPage(hit.page)
    }

    private fun revealPdfPage(page: Int) {
        val note = open.value ?: return
        val slice = backdrop.value.getOrNull(page - 1) ?: return
        val height = session.document.sourceHeight
        if (height <= 0.0) return
        reveal = note.path to (slice.topPagePx.toDouble() / height).coerceIn(0.0, 1.0)
        canvasToken.value += 1
    }

    /** Says once per PDF why the search finds nothing, not on every keystroke. */
    private fun explainPdfSearch(path: String, problem: ch.fasrv.fanotes.study.PdfTextProblem) {
        if (problem == ch.fasrv.fanotes.study.PdfTextProblem.NONE || pdfSearchNoticePath == path) return
        pdfSearchNoticePath = path
        message.value = ch.fasrv.fanotes.desk.ChromeText.ui(
            when (problem) {
                ch.fasrv.fanotes.study.PdfTextProblem.NO_TEXT_SOURCE -> "Auf diesem Gerät fehlt die PDF-Textfunktion. Die PDF-Suche braucht Android 15 oder das Systemupdate mit der PDF-Erweiterung."
                ch.fasrv.fanotes.study.PdfTextProblem.SCAN_WITHOUT_TEXT -> "Dieses PDF ist ein Scan ohne Text. Die Suche findet darin nichts."
                else -> "Der PDF-Text konnte nicht gelesen werden."
            },
        )
    }

    /**
     * What this device can read of the PDF's text, for the first [maxPages] pages: its own text layer, through the API
     * it has ([PdfTextLayer]), and the text the desktop synced next to the file (page-text and OCR files). Search keeps
     * the result per note; null when the PDF cannot be read from the vault.
     */
    private fun pdfTextSnapshot(path: String, maxPages: Int): ch.fasrv.fanotes.study.PdfTextSnapshot? {
        val cached = pdfTextCache
        if (cached != null && cached.first == path && cached.second >= maxPages) return cached.third
        val snapshot = readPdfTextSnapshot(path, maxPages) ?: return null
        pdfTextCache = Triple(path, maxPages, snapshot)
        return snapshot
    }

    private fun readPdfTextSnapshot(path: String, maxPages: Int): ch.fasrv.fanotes.study.PdfTextSnapshot? {
        val bytes = notePdfBytes(path) ?: return null
        val synced = syncedPdfText(path, bytes)
        var api = PdfTextLayer.api()
        var lines: List<List<String>>? = null
        if (api != ch.fasrv.fanotes.study.PdfTextApi.NONE) {
            val file = java.io.File.createTempFile("fanotes-pdf-text", ".pdf")
            try {
                file.writeBytes(bytes)
                lines = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                    PdfTextLayer.read(api, descriptor, maxPages, ::openNotePdf)?.map { ch.fasrv.fanotes.study.linesFromRuns(it) }
                }
            } catch (error: LinkageError) {
                // The system does not have the class or method after all (a build without the extension).
                if (PdfTextLayer.notice(error)) api = ch.fasrv.fanotes.study.PdfTextApi.NONE
            } catch (_: Exception) {
                lines = null
            } finally {
                file.delete()
            }
        }
        return ch.fasrv.fanotes.study.PdfTextSnapshot(api, lines, synced)
    }

    /** The desktop's text of this exact PDF: the page-text record and the OCR transcript, if sync brought them. */
    private fun syncedPdfText(path: String, bytes: ByteArray): Map<Int, String> {
        val size = bytes.size.toLong()
        val stamp = ch.fasrv.fanotes.desk.pdfByteStamp(bytes)
        fun text(sidecar: String) = try {
            graph.vault.read(sidecar)?.decodeToString()
        } catch (_: Exception) {
            null
        }
        return ch.fasrv.fanotes.desk.syncedPdfPages(
            ch.fasrv.fanotes.desk.desktopPageTextPages(text(ch.fasrv.fanotes.desk.desktopPageTextSidecar(path)), path, size, stamp),
            ch.fasrv.fanotes.desk.desktopPdfOcrPages(text(ch.fasrv.fanotes.desk.desktopPdfOcrSidecar(path)), path, size, stamp),
        )
    }

    // -- Lernwerkzeuge: Aufträge, Markierungen, Blöcke ------------------------------------------

    /**
     * The running task timer: note, task and the clocks at its last checkpoint. It keeps running when the panel closes and
     * when the app goes to the background, and it is stored with the vault so a killed process picks it up again.
     */
    val studyTimer = MutableStateFlow<ch.fasrv.fanotes.study.StudyTimerRun?>(null)
    val studyScanning = MutableStateFlow(false)

    /** False when this device cannot detect assignments at all: no PDF text API and no text from the desktop next to the PDF. */
    val studyDetectionAvailable = MutableStateFlow(true)
    private var autoScannedPath: String? = null
    private var studyTimerJob: Job? = null
    private val STUDY_TIMER_SAVE_MS = 60_000L

    /** Kind id and index of the study block whose editor is open. */
    val studyEdit = MutableStateFlow<StudyEditTarget?>(null)

    private fun storedTasks(): ch.fasrv.fanotes.study.StudyTaskList =
        ch.fasrv.fanotes.study.readTaskList(markdown.value) ?: ch.fasrv.fanotes.study.StudyTaskList(emptyList(), emptyList())

    private fun commitTasks(list: ch.fasrv.fanotes.study.StudyTaskList, typed: Boolean = true) {
        if (open.value?.kind != NoteKind.PDF) return
        updateMarkdown(ch.fasrv.fanotes.study.writeTaskList(markdown.value, list), typed)
    }

    fun updateStudyTask(id: String, typed: Boolean = true, change: (ch.fasrv.fanotes.study.StudyTask) -> ch.fasrv.fanotes.study.StudyTask) {
        commitTasks(ch.fasrv.fanotes.study.updateTask(storedTasks(), id, change), typed)
    }

    fun addStudyTask() {
        val list = storedTasks()
        val task = ch.fasrv.fanotes.study.newManualTask(list.tasks, pdfThumbPage.value)
        commitTasks(list.copy(tasks = ch.fasrv.fanotes.study.sortTasks(list.tasks + task)))
        studyEditingTask.value = task.id
    }

    /** Id of the task whose fields are open for editing. */
    val studyEditingTask = MutableStateFlow<String?>(null)

    fun removeStudyTask(id: String) {
        if (studyTimer.value?.taskId == id) stopStudyTimer()
        commitTasks(ch.fasrv.fanotes.study.removeTask(storedTasks(), id))
    }

    /** Scrolls the PDF to [page]. False, with a notice, while the PDF's pages are not on screen yet. */
    fun jumpToStudyPage(page: Int): Boolean {
        if (backdrop.value.none { it.isPdfPage() }) {
            message.value = ch.fasrv.fanotes.desk.ChromeText.ui("Das PDF wird noch geladen …")
            return false
        }
        goToPdfPage(page)
        return true
    }

    /** Whether "Neu erkennen" can work on this PDF at all; the Aufträge panel asks when it opens. */
    private fun refreshStudyDetection() {
        val note = open.value ?: return
        if (note.kind != NoteKind.PDF) return
        viewModelScope.launch {
            val possible = withContext(Dispatchers.IO) {
                val synced = try {
                    graph.vault.exists(ch.fasrv.fanotes.desk.desktopPageTextSidecar(note.path)) || graph.vault.exists(ch.fasrv.fanotes.desk.desktopPdfOcrSidecar(note.path))
                } catch (_: Exception) {
                    false
                }
                ch.fasrv.fanotes.study.taskDetectionPossible(PdfTextLayer.api(), synced)
            }
            if (open.value?.path == note.path) studyDetectionAvailable.value = possible
        }
    }

    /**
     * Re-reads the PDF text and merges the assignments into the stored list; ticks, timers and manual edits stay.
     * The text comes from the device's PDF text API (Android 15, or Android 12 to 14 with the system extension) and,
     * for scans and devices without it, from the text the desktop synced. [automatic] is the scan the panel starts
     * by itself on the first visit: it runs once per note and stays quiet when the device cannot scan at all.
     */
    fun scanStudyTasks(automatic: Boolean = false) {
        val note = open.value ?: return
        if (note.kind != NoteKind.PDF || studyScanning.value) return
        if (automatic) {
            if (autoScannedPath == note.path) return
            autoScannedPath = note.path
        }
        studyScanning.value = true
        viewModelScope.launch {
            val snapshot = withContext(Dispatchers.IO) {
                readPdfTextSnapshot(note.path, ch.fasrv.fanotes.study.MAX_TASK_SCAN_PAGES)?.also {
                    pdfTextCache = Triple(note.path, ch.fasrv.fanotes.study.MAX_TASK_SCAN_PAGES, it)
                }
            }
            studyScanning.value = false
            if (open.value?.path != note.path) return@launch
            val problem = snapshot?.let { ch.fasrv.fanotes.study.pdfTextProblem(it) } ?: ch.fasrv.fanotes.study.PdfTextProblem.UNREADABLE
            studyDetectionAvailable.value = problem != ch.fasrv.fanotes.study.PdfTextProblem.NO_TEXT_SOURCE
            if (problem != ch.fasrv.fanotes.study.PdfTextProblem.NONE || snapshot == null) {
                // Without any text source the panel explains it in place; the toast would repeat on every visit.
                if (!(automatic && problem == ch.fasrv.fanotes.study.PdfTextProblem.NO_TEXT_SOURCE)) {
                    message.value = ch.fasrv.fanotes.desk.ChromeText.ui(
                        when (problem) {
                            ch.fasrv.fanotes.study.PdfTextProblem.NO_TEXT_SOURCE -> "Auf diesem Gerät fehlt die PDF-Textfunktion. Erkenne die Aufträge am Computer (Sync) oder füge sie von Hand hinzu."
                            ch.fasrv.fanotes.study.PdfTextProblem.SCAN_WITHOUT_TEXT -> "Scan ohne Text. Erkenne die Aufträge am Computer (Sync) oder füge sie von Hand hinzu."
                            else -> "Das PDF konnte nicht gelesen werden. Es ist vielleicht beschädigt oder passwortgeschützt. Du kannst Aufträge von Hand hinzufügen."
                        },
                    )
                }
                return@launch
            }
            val detected = ch.fasrv.fanotes.study.detectTasks(ch.fasrv.fanotes.study.taskScanPages(snapshot))
            val before = ch.fasrv.fanotes.study.readTaskList(markdown.value)
            val merged = ch.fasrv.fanotes.study.mergeDetected(before, detected)
            if (merged.tasks.isNotEmpty() || before != null) commitTasks(merged)
            message.value = if (detected.isEmpty()) "Keine Aufträge im Text gefunden. Du kannst sie von Hand hinzufügen." else if (ch.fasrv.fanotes.desk.ChromeText.language == "en") "${detected.size} assignments found." else "${detected.size} Aufträge erkannt."
        }
    }

    private fun elapsedNow() = android.os.SystemClock.elapsedRealtime()

    fun toggleStudyTimer(id: String) {
        val running = studyTimer.value
        val path = open.value?.path ?: return
        stopStudyTimer()
        if (running?.taskId == id) return
        startStudyTimer(ch.fasrv.fanotes.study.StudyTimerRun(path, id, System.currentTimeMillis(), elapsedNow()))
    }

    private fun startStudyTimer(run: ch.fasrv.fanotes.study.StudyTimerRun) {
        studyTimerJob?.cancel()
        studyTimer.value = run
        graph.writeStudyTimer(graph.vaultId, run.stored().toJson())
        studyTimerJob = viewModelScope.launch {
            while (true) {
                kotlinx.coroutines.delay(STUDY_TIMER_SAVE_MS)
                saveStudyTimer(keepRunning = true)
            }
        }
    }

    /** The timer is over: no job, no state, nothing stored. */
    private fun endStudyTimer() {
        studyTimerJob?.cancel()
        studyTimer.value = null
        graph.writeStudyTimer(graph.vaultId, null)
    }

    private fun addStudySeconds(taskId: String, seconds: Int) {
        if (seconds > 0) updateStudyTask(taskId, typed = false) { it.copy(spentSec = (it.spentSec + seconds).coerceAtMost(86_400 * 7)) }
    }

    /**
     * Adds the time since the last checkpoint to the task and moves the checkpoint. While the timer runs the note is
     * written at most once a minute; pause, stop, a note switch and leaving or returning to the app write it too.
     * A stretch longer than the limit (a timer forgotten for hours) does not count and ends the timer.
     */
    private fun saveStudyTimer(keepRunning: Boolean) {
        val run = studyTimer.value ?: return
        if (open.value?.path != run.path || storedTasks().tasks.none { it.id == run.taskId }) {
            endStudyTimer()
            return
        }
        val nowMono = elapsedNow()
        val nowWall = System.currentTimeMillis()
        val credit = run.creditAt(nowMono)
        addStudySeconds(run.taskId, credit.seconds)
        when {
            credit.expired -> {
                endStudyTimer()
                message.value = ch.fasrv.fanotes.desk.ChromeText.ui(ch.fasrv.fanotes.study.STUDY_TIMER_EXPIRED)
            }
            keepRunning -> {
                val next = run.afterCheckpoint(credit, nowWall, nowMono)
                studyTimer.value = next
                graph.writeStudyTimer(graph.vaultId, next.stored().toJson())
            }
            else -> endStudyTimer()
        }
    }

    /**
     * The app leaves or returns to the foreground: write the elapsed time, the timer keeps running (unless the app
     * was gone for longer than the limit).
     */
    fun flushStudyTimer() {
        if (studyTimer.value != null) saveStudyTimer(keepRunning = true)
    }

    fun stopStudyTimer() {
        if (studyTimer.value == null) return
        saveStudyTimer(keepRunning = false)
    }

    /**
     * A note opened. A timer that was running when the process died continues here with the time that passed,
     * counted up to the limit; an older one is dropped. A timer of another note stays stored until that note opens.
     */
    private fun resumeStudyTimer(path: String) {
        if (studyTimer.value != null) return
        val vault = graph.vaultId
        val raw = graph.readStudyTimer(vault) ?: return
        val record = ch.fasrv.fanotes.study.studyTimerRecordFromJson(raw)
        if (record == null) {
            graph.writeStudyTimer(vault, null)
            return
        }
        val nowWall = System.currentTimeMillis()
        val credit = record.creditAt(nowWall)
        if (record.path != path) {
            if (credit.expired) graph.writeStudyTimer(vault, null)
            return
        }
        if (storedTasks().tasks.none { it.id == record.taskId }) {
            graph.writeStudyTimer(vault, null)
            return
        }
        addStudySeconds(record.taskId, credit.seconds)
        if (credit.expired) {
            graph.writeStudyTimer(vault, null)
            message.value = ch.fasrv.fanotes.desk.ChromeText.ui(ch.fasrv.fanotes.study.STUDY_TIMER_EXPIRED)
            return
        }
        startStudyTimer(record.resumed(credit, nowWall, elapsedNow()))
    }

    /** A study block named by kind, offset in the whole note and a hash of its JSON. */
    data class StudyEditTarget(val kind: ch.fasrv.fanotes.study.StudyKind, val from: Int, val hash: Int)

    fun studyBlockFor(target: StudyEditTarget) =
        ch.fasrv.fanotes.study.locateStudyBlock(markdown.value, target.kind, target.from, target.hash)

    fun openStudyBlock(kind: String, from: Int, hash: Int) {
        val studyKind = ch.fasrv.fanotes.study.StudyKind.of(kind) ?: return
        studyEdit.value = StudyEditTarget(studyKind, from, hash)
    }

    fun closeStudyBlock() {
        studyEdit.value = null
    }

    /** Writes an edited block straight back into the note, unless the block moved or changed since it was opened. */
    fun writeStudyBlock(data: ch.fasrv.fanotes.json.JsonValue) {
        val target = studyEdit.value ?: return
        val ref = studyBlockFor(target)
        if (ref == null) {
            studyEdit.value = null
            message.value = "Deine Änderung wurde nicht gespeichert, weil sich die Notiz geändert hat. Öffne den Block neu."
            return
        }
        val next = ch.fasrv.fanotes.study.writeStudyBlockMerged(markdown.value, ref, data)
        updateMarkdown(next)
        val written = ch.fasrv.fanotes.study.findStudyBlocks(next).firstOrNull { it.from == ref.from && it.kind == target.kind }
        studyEdit.value = written?.let { target.copy(from = it.from, hash = ch.fasrv.fanotes.study.studyBodyHash(it.body)) }
    }

    /** Puts the caret on the block's first JSON line so the source shows. */
    fun showStudySource() {
        val ref = studyEdit.value?.let { studyBlockFor(it) } ?: return
        studyEdit.value = null
        requestGotoLine((ref.startLine + 1).toString())
    }

    fun insertStudyTemplate(kind: ch.fasrv.fanotes.study.StudyKind, cryptoTool: ch.fasrv.fanotes.study.crypto.CryptoTool? = null) {
        if (open.value == null) {
            message.value = "Öffne zuerst eine Notiz."
            return
        }
        if (open.value?.kind == NoteKind.PDF) {
            message.value = "In ein PDF lassen sich keine Lernwerkzeuge einfügen. Öffne eine Textnotiz."
            return
        }
        updateMarkdown(ch.fasrv.fanotes.study.insertStudyBlock(markdown.value, kind, ch.fasrv.fanotes.study.starterBlockJson(kind, cryptoTool)))
        showText.value = true
        editorMenu.value = null
    }

    /** Opens the Aufträge or Markierungen panel of the open PDF. */
    fun openStudyPanel(tab: String) {
        if (open.value?.kind != NoteKind.PDF) {
            message.value = "Öffne zuerst ein PDF."
            return
        }
        openEditorMenu(tab)
    }

    val pdfThumbs = MutableStateFlow<List<Bitmap>>(emptyList())
    val pdfThumbOpen = MutableStateFlow(false)
    val pdfThumbPage = MutableStateFlow(1)
    val pdfPageCount = MutableStateFlow(0)
    private var pdfThumbJob: kotlinx.coroutines.Job? = null

    fun togglePdfThumbs() {
        val next = !pdfThumbOpen.value
        pdfThumbOpen.value = next
        if (next && pdfThumbs.value.isEmpty()) loadPdfThumbs()
    }

    fun notePdfPage(page: Int) {
        if (page >= 1 && page != pdfThumbPage.value) pdfThumbPage.value = page
    }

    fun showPdfThumb(page: Int) {
        goToPdfPage(page)
    }

    val sheetAdjusted = MutableStateFlow(false)
    val sheetReset = MutableStateFlow(0)
    val pdfSearchFocus = MutableStateFlow(0)
    val pdfZoom = MutableStateFlow(1.0)
    val pdfZoomMode = MutableStateFlow("custom")
    val pdfCameraCommand = MutableStateFlow<Pair<Int, String>?>(null)

    fun noteSheetAdjusted(active: Boolean) {
        if (sheetAdjusted.value != active) sheetAdjusted.value = active
    }

    fun resetSheet() {
        sheetReset.value += 1
    }

    fun focusPdfSearch() {
        val menu = editorMenu.value
        if (menu != "pdf-search" && menu != "search") openEditorMenu("pdf-search")
        pdfSearchFocus.value += 1
    }

    fun requestPdfCamera(command: String) {
        val token = (pdfCameraCommand.value?.first ?: 0) + 1
        pdfCameraCommand.value = token to command
    }

    fun notePdfZoom(zoom: Float, mode: String) {
        if (pdfZoom.value != zoom.toDouble()) pdfZoom.value = zoom.toDouble()
        if (pdfZoomMode.value != mode) pdfZoomMode.value = mode
    }

    fun goToPdfPage(page: Int) {
        val count = backdrop.value.count { it.isPdfPage() }
        if (count <= 0) return
        val target = ch.fasrv.fanotes.desk.pdfPageTarget(page.toDouble(), count)
        pdfThumbPage.value = target
        revealPdfPage(target)
    }

    private fun clearPdfThumbs() {
        pdfThumbJob?.cancel()
        pdfThumbOpen.value = false
        pdfThumbPage.value = 1
        pdfPageCount.value = 0
        val old = pdfThumbs.value
        pdfThumbs.value = emptyList()
        old.forEach { if (!it.isRecycled) it.recycle() }
    }

    private fun loadPdfThumbs() {
        val note = open.value ?: return
        if (note.kind != NoteKind.PDF) return
        pdfThumbJob?.cancel()
        pdfThumbJob = viewModelScope.launch {
            val rendered = withContext(Dispatchers.IO) { renderPdfThumbs(note.path) }
            if (open.value?.path != note.path) {
                rendered.bitmaps.forEach { if (!it.isRecycled) it.recycle() }
                return@launch
            }
            val old = pdfThumbs.value
            pdfPageCount.value = rendered.pageCount
            pdfThumbs.value = rendered.bitmaps
            old.forEach { if (!it.isRecycled) it.recycle() }
        }
    }

    private data class ThumbBatch(val pageCount: Int, val bitmaps: List<Bitmap>)

    private fun renderPdfThumbs(path: String): ThumbBatch {
        val bytes = notePdfBytes(path) ?: return ThumbBatch(0, emptyList())
        val file = java.io.File.createTempFile("fanotes-pdf-thumb", ".pdf")
        val built = ArrayList<Bitmap>()
        return try {
            file.writeBytes(bytes)
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                openNotePdf(descriptor).use { renderer ->
                    val shown = ch.fasrv.fanotes.desk.pdfThumbPages(
                        renderer.pageCount,
                        minOf(renderer.pageCount, ch.fasrv.fanotes.desk.PDF_NOTE_PAGE_CAP),
                    )
                    for (index in 0 until shown) {
                        renderer.openPage(index).use { page ->
                            val height = ch.fasrv.fanotes.desk.pdfThumbHeight(page.width, page.height)
                            val bitmap = Bitmap.createBitmap(
                                ch.fasrv.fanotes.desk.PDF_THUMB_WIDTH * 2,
                                height * 2,
                                Bitmap.Config.ARGB_8888,
                            )
                            built += bitmap
                            android.graphics.Canvas(bitmap).drawColor(android.graphics.Color.WHITE)
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        }
                    }
                    ThumbBatch(renderer.pageCount, built)
                }
            }
        } catch (_: Exception) {
            built.forEach { if (!it.isRecycled) it.recycle() }
            ThumbBatch(0, emptyList())
        } finally {
            file.delete()
        }
    }

    val noteSearchQuery = MutableStateFlow("")
    val noteSearchHits = MutableStateFlow<List<ch.fasrv.fanotes.desk.NoteSearchHit>>(emptyList())
    val noteSearchIndex = MutableStateFlow(0)
    val noteSearchCaseSensitive = MutableStateFlow(false)
    val noteSearchRegexp = MutableStateFlow(false)
    val noteSearchWholeWord = MutableStateFlow(false)
    val noteSearchFocus = MutableStateFlow(0)
    val showGotoLine = MutableStateFlow(false)
    private var noteSearchSelection: Pair<Int, Int>? = null

    private fun noteSearchOptions() = ch.fasrv.fanotes.desk.NoteSearchOptions(
        caseSensitive = noteSearchCaseSensitive.value,
        wholeWord = noteSearchWholeWord.value,
        regexp = noteSearchRegexp.value,
    )

    /** Finds in the whole note, including a folded heading body, and selects the first hit. */
    fun updateNoteSearch(query: String) {
        noteSearchQuery.value = query
        if (query.trim().isEmpty()) {
            noteSearchHits.value = emptyList()
            noteSearchIndex.value = 0
            return
        }
        val hits = ch.fasrv.fanotes.desk.searchNoteText(markdown.value, query, options = noteSearchOptions())
        noteSearchHits.value = hits
        noteSearchIndex.value = 0
        if (hits.isNotEmpty()) revealNoteSearch(0) else canvasToken.value += 1
    }

    /** Searches the edited text again and keeps the current position near where it was. Nothing is selected. */
    private fun refreshNoteSearchHits() {
        val query = noteSearchQuery.value
        if (query.trim().isEmpty()) return
        val previous = noteSearchHits.value.getOrNull(noteSearchIndex.value)?.start ?: 0
        val hits = ch.fasrv.fanotes.desk.searchNoteText(markdown.value, query, options = noteSearchOptions())
        noteSearchHits.value = hits
        noteSearchIndex.value = if (hits.isEmpty()) 0 else ch.fasrv.fanotes.desk.nextSearchHitIndex(hits, previous, true)
    }

    /** Closing the find bar forgets the query, the hits and a pending selection. */
    private fun clearNoteSearch() {
        noteSearchQuery.value = ""
        noteSearchHits.value = emptyList()
        noteSearchIndex.value = 0
        noteSearchSelection = null
    }

    fun setNoteSearchCaseSensitive(enabled: Boolean) {
        if (noteSearchCaseSensitive.value == enabled) return
        noteSearchCaseSensitive.value = enabled
        updateNoteSearch(noteSearchQuery.value)
    }

    fun setNoteSearchRegexp(enabled: Boolean) {
        if (noteSearchRegexp.value == enabled) return
        noteSearchRegexp.value = enabled
        updateNoteSearch(noteSearchQuery.value)
    }

    fun setNoteSearchWholeWord(enabled: Boolean) {
        if (noteSearchWholeWord.value == enabled) return
        noteSearchWholeWord.value = enabled
        updateNoteSearch(noteSearchQuery.value)
    }

    fun openGotoLine() {
        showGotoLine.value = true
    }

    fun closeGotoLine() {
        showGotoLine.value = false
    }

    /** Ctrl-F: focus the search field, using a short selection as the query. */
    fun openNoteSearch(selected: String) {
        val next = ch.fasrv.fanotes.desk.searchQueryFromSelection(noteSearchQuery.value, selected)
        if (next != noteSearchQuery.value) updateNoteSearch(next)
        showText.value = true
        if (editorMenu.value != "search") openEditorMenu("search")
        noteSearchFocus.value += 1
    }

    /** Ctrl-G and F3. An empty query opens the search field instead. */
    fun findInNote(forward: Boolean, visibleOffset: Int, selected: String) {
        if (noteSearchQuery.value.trim().isEmpty()) {
            openNoteSearch(selected)
            return
        }
        val hits = noteSearchHits.value
        if (hits.isEmpty()) return
        val source = ch.fasrv.fanotes.desk.sourceOffsetForVisible(markdown.value, foldedHeadings.value, visibleOffset)
        val index = ch.fasrv.fanotes.desk.nextSearchHitIndex(hits, source, forward)
        if (index >= 0) revealNoteSearch(index)
    }

    fun stepNoteSearch(direction: Int) {
        val hits = noteSearchHits.value
        if (hits.isEmpty() || (direction != 1 && direction != -1)) return
        revealNoteSearch((noteSearchIndex.value + direction).mod(hits.size))
    }

    fun showNoteSearchHit(index: Int) {
        revealNoteSearch(index)
    }

    fun takeNoteSearchSelection(): Pair<Int, Int>? {
        val pending = noteSearchSelection ?: return null
        noteSearchSelection = null
        return pending
    }

    private fun revealNoteSearch(index: Int) {
        val hit = noteSearchHits.value.getOrNull(index) ?: return
        noteSearchIndex.value = index
        showText.value = true
        noteSearchSelection = hit.start to hit.end
        canvasToken.value += 1
    }

    /** Replaces the selected hit in the whole note, including a folded heading body. */
    fun replaceCurrentNoteSearch(replacement: String) {
        if (noteSearchQuery.value.trim().isEmpty()) return
        val full = markdown.value
        val hit = noteSearchHits.value.getOrNull(noteSearchIndex.value) ?: return
        val options = noteSearchOptions()
        if (!ch.fasrv.fanotes.desk.noteHitStillMatches(full, hit)) {
            // The text changed under the hit: look again instead of replacing the wrong range.
            refreshNoteSearchHits()
            return
        }
        val next = ch.fasrv.fanotes.desk.replaceNoteMatch(full, hit, replacement, options.regexp)
        if (next == full) return
        foldedHeadings.value = ch.fasrv.fanotes.desk.shiftFoldedLines(full, next, foldedHeadings.value)
        updateMarkdown(next)
        updateNoteSearch(noteSearchQuery.value)
    }

    /** Replaces every hit in the whole note, including folded heading bodies. */
    fun replaceAllNoteSearch(replacement: String) {
        val query = noteSearchQuery.value
        if (query.trim().isEmpty()) return
        val full = markdown.value
        val next = ch.fasrv.fanotes.desk.replaceAllNoteMatches(full, query, replacement, noteSearchOptions())
        if (next == full) return
        foldedHeadings.value = ch.fasrv.fanotes.desk.shiftFoldedLines(full, next, foldedHeadings.value)
        updateMarkdown(next)
        updateNoteSearch(query)
    }

    fun jumpToOutline(line: Int) {
        showText.value = true
        outlineJump.value = line
    }

    fun consumeOutlineJump() {
        outlineJump.value = null
    }

    /** Asks the open editor to run CodeMirror's go-to-line field. */
    fun requestGotoLine(input: String) {
        showText.value = true
        gotoLineInput.value = input
    }

    fun consumeGotoLine() {
        gotoLineInput.value = null
    }

    /** [typed] false for writes the app makes itself (the task timer): they are no keystroke in the page statistics. */
    fun updateMarkdown(value: String, typed: Boolean = true) {
        if (refusedOnUnloaded()) return
        val now = System.currentTimeMillis()
        val large = ch.fasrv.fanotes.desk.isLargeNote(value.length)
        if (typed) {
            if (large) {
                // Large note: keystroke statistics are folded into the page payload after a typing pause.
                pendingKeystrokes.add(now to lastTypedAtMs)
                schedulePendingKeystrokes()
            } else {
                flushPendingKeystrokes()
                rememberActivity { ch.fasrv.fanotes.desk.recordKeystroke(it, now, lastTypedAtMs) }
            }
            lastTypedAtMs = now
        }
        markdown.value = value
        if (noteSearchQuery.value.isNotEmpty() && !large) refreshNoteSearchHits()
        // Tags of a large note follow the typing pause (settledMarkdown collector below).
        if (!large) open.value?.path?.let { rememberTags(it, value) }
        noteChanged()
    }

    private val pendingKeystrokes = ArrayList<Pair<Long, Long?>>()
    private var keystrokeJob: Job? = null

    private fun schedulePendingKeystrokes() {
        keystrokeJob?.cancel()
        keystrokeJob = viewModelScope.launch {
            kotlinx.coroutines.delay(ch.fasrv.fanotes.desk.LARGE_NOTE_SETTLE_MS)
            flushPendingKeystrokes()
        }
    }

    /** Applies keystrokes counted while a large note was being typed in; one payload copy for the whole burst. */
    private fun flushPendingKeystrokes() {
        keystrokeJob?.cancel()
        if (pendingKeystrokes.isEmpty()) return
        val batch = pendingKeystrokes.toList()
        pendingKeystrokes.clear()
        rememberActivity { first ->
            batch.fold(first) { stats, (at, last) -> ch.fasrv.fanotes.desk.recordKeystroke(stats, at, last) }
        }
    }

    /**
     * The note text for work that needs the whole text (word count, language, tag list, PDF marks): follows
     * [markdown] at once for normal notes and after a typing pause for large ones.
     */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val settledMarkdown: StateFlow<String> = markdown
        .transformLatest { text ->
            if (ch.fasrv.fanotes.desk.isLargeNote(text.length)) kotlinx.coroutines.delay(ch.fasrv.fanotes.desk.LARGE_NOTE_SETTLE_MS)
            emit(text)
        }
        .stateIn(viewModelScope, SharingStarted.Eagerly, "")

    init {
        viewModelScope.launch {
            settledMarkdown.collect { text ->
                if (!ch.fasrv.fanotes.desk.isLargeNote(text.length)) return@collect
                val path = open.value?.path ?: return@collect
                val tags = withContext(Dispatchers.Default) { parseNoteTags(text) }
                if (open.value?.path == path && markdown.value === text) {
                    tagIndex.value = if (tags.isEmpty()) tagIndex.value - path else tagIndex.value + (path to tags)
                }
                flushPendingKeystrokes()
            }
        }
    }

    fun recordFinishedStroke(stroke: ch.fasrv.fanotes.ink.InkStroke) {
        val now = System.currentTimeMillis()
        val document = session.document
        val length = ch.fasrv.fanotes.desk.strokeLengthMm(stroke, document.sourceWidth, document.sourceHeight)
        val count = stroke.pointCount
        val duration = if (count > 0) (stroke.t(count - 1) - stroke.t(0)).coerceAtLeast(0.0).toLong() else 0L
        rememberActivity { ch.fasrv.fanotes.desk.recordInkActivity(it, count, length, duration, now, lastStrokeEndedAtMs) }
        lastStrokeEndedAtMs = now
        noteChanged()
    }

    fun recordErasedStrokes(removed: Int) {
        if (removed <= 0) return
        rememberActivity { ch.fasrv.fanotes.desk.recordInkErased(it, removed, System.currentTimeMillis()) }
        noteChanged()
    }

    private fun rememberActivity(transform: (ch.fasrv.fanotes.desk.PageStats) -> ch.fasrv.fanotes.desk.PageStats) {
        val note = open.value ?: return
        val now = System.currentTimeMillis()
        val before = ch.fasrv.fanotes.desk.parsePageStats(note.payload.obj("pageStats"), now)
        val stats = transform(before)
        val payload = (note.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
        payload.put("pageStats", ch.fasrv.fanotes.desk.mergePageStats(note.payload.obj("pageStats"), stats))
        open.value = note.copy(payload = payload)
        graph.accountStats().record(
            ch.fasrv.fanotes.desk.AccountActivity(
                note.path,
                typingMs = stats.typingMs - before.typingMs,
                strokes = (stats.inkStrokes - before.inkStrokes).toLong(),
                penMs = stats.inkPenDownMs - before.inkPenDownMs,
            ),
        )
    }

    // Account statistics (AccountStats.kt): the time a note is open on screen, typing, pen and words added go to this
    // device's file in `.fanotes/stats/`, which syncs with the account; the Statistik page shows the sum of all devices.
    private var accountNotePath: String? = null
    private var accountDwellFromMs = 0L
    private var accountTicker: kotlinx.coroutines.Job? = null

    init {
        viewModelScope.launch { open.map { it?.path }.distinctUntilChanged().collect { accountNoteChanged(it) } }
    }

    private fun bookAccountDwell(now: Long = System.currentTimeMillis()) {
        val path = accountNotePath ?: return
        val from = accountDwellFromMs
        accountDwellFromMs = if (from > 0L) now else 0L
        if (from <= 0L) return
        val elapsed = (now - from).coerceIn(0L, ACCOUNT_MAX_DWELL_MS)
        if (elapsed > 0) graph.accountStats().record(ch.fasrv.fanotes.desk.AccountActivity(path, dwellMs = elapsed))
    }

    private fun accountNoteChanged(path: String?) {
        val now = System.currentTimeMillis()
        bookAccountDwell(now)
        accountNotePath = path
        accountDwellFromMs = if (path != null && accountTicker?.isActive == true) now else 0L
        if (path != null) graph.accountStats().record(ch.fasrv.fanotes.desk.AccountActivity(path, opened = true))
    }

    private fun flushAccountStats() {
        val recorder = graph.accountStats()
        if (recorder.hasPending()) graph.scope.launch(Dispatchers.IO) { recorder.flush() }
    }

    /** The app came to the front: time on the open note counts again, booked every two minutes. */
    fun resumeAccountStats() {
        if (accountNotePath != null) accountDwellFromMs = System.currentTimeMillis()
        accountTicker?.cancel()
        accountTicker = viewModelScope.launch {
            while (true) {
                kotlinx.coroutines.delay(ACCOUNT_FLUSH_MS)
                bookAccountDwell()
                flushAccountStats()
            }
        }
    }

    /** The app left the front: the time so far is booked and written; nothing counts while it is away. */
    fun pauseAccountStats() {
        bookAccountDwell()
        accountDwellFromMs = 0L
        accountTicker?.cancel()
        accountTicker = null
        flushAccountStats()
    }

    /** An edit of the text the user can see, with folded heading bodies still in the note. */
    internal fun updateVisibleMarkdown(previousVisible: String, nextVisible: String, from: ShownPage = shownPage) {
        if (!shows(from)) {
            if (!stillTheSame(from)) return changeLeft(from) { it.withVisibleText(previousVisible, nextVisible) }
            // Kept in step, so the next key before the page's next frame finds the same note again.
            from.left = from.left?.withVisibleText(previousVisible, nextVisible)
        }
        if (foldedHeadings.value.isEmpty()) {
            updateMarkdown(nextVisible)
            return
        }
        val full = ch.fasrv.fanotes.desk.applyFoldedEdit(markdown.value, foldedHeadings.value, previousVisible, nextVisible)
        foldedHeadings.value = ch.fasrv.fanotes.desk.shiftFoldedLines(markdown.value, full, foldedHeadings.value)
        updateMarkdown(full)
    }

    // ---- What a page view sends after its note was left ----------------------------------------------------------

    /**
     * The opening of a note the main page shows. The page view gets it with the note's content and hands it back with every
     * change: until its next frame it still shows the note before, and a change made then is that note's.
     */
    internal var shownPage by androidx.compose.runtime.mutableStateOf(ShownPage())
        private set
    internal var shownSplit by androidx.compose.runtime.mutableStateOf(ShownPage())
        private set

    internal fun shows(page: ShownPage) = page === shownPage

    /** Before the main page shows something else. [keep] false: the note went to the trash, nothing is written for it. */
    private fun turnPage(keep: Boolean = true) {
        shownPage.left = open.value?.takeIf { keep }?.let {
            LeftNote(graph.boundVault(), it, markdown.value, foldedHeadings.value, session.document, noteTextFieldBase?.takeIf { base -> base.first == it.path }?.second)
        }
        val before = shownPage
        shownPage = ShownPage()
        before.turned.complete(Unit)
    }

    private fun turnSplit(keep: Boolean = true) {
        shownSplit.left = splitNote?.takeIf { keep }?.let {
            LeftNote(graph.boundVault(), it, splitMarkdown.value, splitFolded.value, splitSession.document, splitTextFieldBase?.takeIf { base -> base.first == it.path }?.second)
        }
        val before = shownSplit
        shownSplit = ShownPage()
        before.turned.complete(Unit)
    }

    /** The note was only read again, and its text is the one the page still shows. */
    private fun stillTheSame(page: ShownPage) = page.left?.let {
        it.home.id == graph.vaultId && it.note.path == open.value?.path && it.text == markdown.value && it.folds == foldedHeadings.value
    } == true

    /** A [change] made in a page whose note was left meanwhile goes into that note's file. */
    private fun changeLeft(page: ShownPage, change: (LeftNote) -> LeftNote) {
        val left = page.left ?: return
        val next = change(left)
        if (next === left) return
        page.left = next
        page.changes += 1
        if (page.saving) return
        page.saving = true
        viewModelScope.launch {
            withContext(kotlinx.coroutines.NonCancellable) {
                try { saveLeft(page) } finally { page.saving = false }
            }
        }
    }

    private suspend fun saveLeft(page: ShownPage) {
        while (true) {
            val left = page.left ?: return
            val seen = page.changes
            val path = left.note.path
            // The folder may be another one by now: the change still goes into the file it was made in.
            val now = graph.boundVault()
            val home = if (now.id == left.home.id) now else left.home
            val hold = graph.noteGate.hold(editorFiles(path))
            try {
                withContext(Dispatchers.IO) { hold.take() }
                val saved = saveMutex.withLock {
                    splitSaveMutex.withLock {
                        withContext(Dispatchers.IO) {
                            home.store.save(left.note, pdfLayouts.saved(home.io, left.note, left.document), left.text, textFieldBase = left.fields, guardDisk = true)
                                .also { if (home.id != graph.vaultId) home.pack() }
                        }
                    }
                }
                page.left = page.left?.let { it.copy(note = it.note.copy(diskStamp = saved.diskStamp)) }
                graph.engine.notifyLocalChange()
                if (seen != page.changes) continue
                // Shown again, or in the other pane: with this change.
                if (home.id == graph.vaultId) remoteFilesApplied(listOf(path), emptyList())
            } catch (error: ch.fasrv.fanotes.vault.NoteChangedOnDiskException) {
                graph.engine.notifyLocalChange()
                refreshTree()
                message.value = "Diese Notiz wurde inzwischen anderswo geändert. Deine Version liegt in „${error.conflictPath.substringAfterLast('/')}“."
            } catch (error: Exception) {
                graph.deviceJournal.saveFailed(path, error)
                message.value = if (WorkCopy().write(left.note, left.text, left.document)) workKept(left.note.title) else SAVE_FAILED_NOTICE
            } finally {
                hold.release()
            }
            if (seen == page.changes) return
        }
    }

    private fun foldsForSections(markdown: String, document: ch.fasrv.fanotes.ink.InkDocument): Set<Int> {
        // Only a section folds a heading; a subsection is no markdown heading (desktop `topLevelSectionIndex`).
        val sorted = ch.fasrv.fanotes.ink.topLevelSections(document)
        return sorted.mapIndexedNotNull { index, section ->
            if (!section.collapsed) null else ch.fasrv.fanotes.desk.headingLineForSection(markdown, index)
        }.toSet()
    }

    fun addPdfQuote(page: Int, quote: String, kind: String) {
        if (open.value?.kind != NoteKind.PDF) return
        updateMarkdown(writePdfMarks(markdown.value, addPdfMark(readPdfMarks(markdown.value), page, quote, kind)))
    }

    fun removePdfQuote(id: String) {
        if (open.value?.kind != NoteKind.PDF) return
        updateMarkdown(writePdfMarks(markdown.value, readPdfMarks(markdown.value).filter { it.id != id }))
    }

    fun correctTranscriptWord(from: String, to: String, lineIndex: Int? = null) {
        val replacement = to.trim()
        if (from.isBlank() || replacement.isEmpty() || from == replacement) return
        val document = session.document
        val transcript = document.extras.string("searchTranscript") ?: return
        val next = replaceTranscriptWord(transcript, from, replacement, lineIndex)
        if (next == transcript) return
        val extras = document.extras.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj
        extras.put("searchTranscript", ch.fasrv.fanotes.json.jsonString(next))
        session.updateDocument(document.copy(extras = extras, updatedAt = isoNow()))
        noteChanged()
    }

    fun setNoteTags(tags: List<String>) {
        if (open.value == null) return
        updateMarkdown(applyNoteTags(markdown.value, tags))
    }

    fun setPenWidth(width: Double) {
        val next = width.coerceIn(1.0, 18.0)
        updateDesk("pen-width", next.toString())
        style.value = style.value.copy(baseWidth = next)
    }

    fun setPenPressure(enabled: Boolean) {
        updateDesk("pressure", if (enabled) "on" else "off")
        style.value = style.value.copy(pressureEnabled = enabled)
    }

    fun setPenColor(color: String) {
        val hex = color.trim().lowercase()
        if (!Regex("#[0-9a-f]{6}").matches(hex)) return
        updateDesk("pen-color", hex)
        style.value = style.value.copy(color = hex)
    }

    fun setArtSymbolSize(value: Double) {
        updateDesk("symbol-size", ch.fasrv.fanotes.ink.snapArtSymbolSize(value).toInt().toString())
    }

    fun setArtSymbolRotation(value: Double) {
        updateDesk("symbol-rotation", ch.fasrv.fanotes.ink.snapArtSymbolRotation(value).toInt().toString())
    }

    fun setArtSymbolOpacity(value: Double) {
        updateDesk("symbol-opacity", ch.fasrv.fanotes.ink.snapArtSymbolOpacity(value).toString())
    }

    fun setArtSymbolCategory(value: String) {
        updateDesk("symbol-category", ch.fasrv.fanotes.ink.artSymbolCategorySetting(value))
    }

    fun setPaper(styleId: String) {
        session.setPaperStyle(styleId, isoNow())
        noteChanged()
    }

    /**
     * Writes the latest snapshot. A stroke that lands while the file is being
     * written is saved again before this returns, so an older snapshot cannot
     * replace a newer one.
     */
    suspend fun saveNow() = save(untilUnchanged = true)

    /**
     * With [untilUnchanged] false (the autosave) one snapshot is written: an edit made meanwhile has its own autosave
     * waiting, and nonstop writing would otherwise write the note over and over without a break.
     */
    private suspend fun save(untilUnchanged: Boolean) {
        saveMutex.withLock {
            if (!dirty) return
            flushPendingKeystrokes()
            while (true) {
                val note = open.value?.let(::withDwell) ?: return
                savePhase.value = "saving"
                val revision = editRevision
                val document = session.document
                val text = markdown.value
                val copy = workCopy
                autosaveLimit.taken()
                try {
                    val ticket = diskWrites.begin()
                    val saveBegan = android.os.SystemClock.elapsedRealtime()
                    val saved = try { withContext(Dispatchers.IO) { try {
                        val base = noteTextFieldBase?.takeIf { it.first == note.path }?.second
                        // The user emptied the note: tell the sync, or it takes the blank file for damage and puts the
                        // server copy back (Kanti+ and the desktop do the same).
                        if (ch.fasrv.fanotes.sync.noteIsBlank(text, document, ch.fasrv.fanotes.desk.parseNoteTextFields(note.payload.array("textFields")))) {
                            ch.fasrv.fanotes.sync.clearedSyncPaths(note.path).forEach(graph.engine::markCleared)
                        }
                        // Written by the user in this editor: also a note cut down to a few words is meant like that.
                        else ch.fasrv.fanotes.sync.clearedSyncPaths(note.path).forEach(graph.engine::markEdited)
                        // guardDisk: a note whose files changed since this editor read them (sync, another app, the
                        // desktop over a shared folder, a delete) is never written over; the edit goes to a conflict copy.
                        val written = graph.store.save(note, pdfLayouts.saved(graph.vault, note, document), text, textFieldBase = base, guardDisk = true)
                        written to historyOf(written)
                    } finally { ticket.end() } } } finally { ticket.end() }
                    val saveMs = android.os.SystemClock.elapsedRealtime() - saveBegan
                    autosaveLimit.wrote(saveMs)
                    graph.deviceJournal.saved(note.path, saveMs)
                    // A forced open may have replaced the note while this one was written: the file is saved, but the
                    // editor now shows another note and must keep its own state. This check comes before the revision
                    // check, otherwise the loop would continue with the other note's editor state.
                    if (open.value?.path != note.path) {
                        graph.engine.notifyLocalChange()
                        return
                    }
                    if (revision != editRevision) {
                        // The next round writes the newer edit over this save: it must know what this save left on disk.
                        open.value = open.value?.copy(diskStamp = saved.first.diskStamp)
                        keepNewerTextFields(note, saved.first)
                        if (untilUnchanged) continue
                        return
                    }
                    open.value = saved.first
                    val wordsAdded = ch.fasrv.fanotes.desk.parsePageStats(saved.first.payload.obj("pageStats"), 0L).document.wordsAdded -
                        ch.fasrv.fanotes.desk.parsePageStats(note.payload.obj("pageStats"), 0L).document.wordsAdded
                    if (wordsAdded > 0) graph.accountStats().record(ch.fasrv.fanotes.desk.AccountActivity(note.path, wordsTyped = wordsAdded.toLong()))
                    adoptSavedTextFields(saved.first)
                    showHistory(saved.second)
                    dirty = false
                    unsaved.value = false
                    savePhase.value = "saved"
                    graph.busy.clear(EDITOR_BUSY_OWNER)
                    graph.engine.notifyLocalChange()
                    refreshTree()
                    recognition.afterSave()
                    copy.saved()
                    return
                } catch (error: ch.fasrv.fanotes.vault.NoteChangedOnDiskException) {
                    graph.deviceJournal.savedAside(note.path)
                    noteChangedElsewhere(note.path, error.conflictPath, revision)
                    return
                } catch (error: Exception) {
                    if (error !is kotlinx.coroutines.CancellationException) graph.deviceJournal.saveFailed(note.path, error)
                    // The note was left meanwhile, with this very work in its recovery copy: the notice says so already, and the
                    // state shown is the next note's by now. Newer work, or any other end of the autosave, is told as always.
                    if (!untilUnchanged && revision <= takenOver) throw kotlinx.coroutines.CancellationException("The work is in the recovery copy.")
                    // A cancelled save is not a failure: the newer save that cancelled it writes the note.
                    savePhase.value = if (error is kotlinx.coroutines.CancellationException) "saving" else "error"
                    // Nothing was written (the note grew past what a note file holds, the storage is full, the folder is
                    // gone): the edit stays open, and a copy of it goes to app storage (not the vault) so it survives
                    // the app going away.
                    if (error !is kotlinx.coroutines.CancellationException) {
                        // The autosave retries; a large page is stored again at most every 30 seconds.
                        if (inBackground || copy.olderThan(30_000)) copy.write(note, text, document)
                    }
                    throw error
                }
            }
        }
    }

    /**
     * The recovery copy of the work in one pane, from the opening of its note until the pane shows another one. Every
     * opening has its own file, so the copy of earlier work that never reached its note is not written over.
     */
    private inner class WorkCopy {
        private var file: File? = null
        private var pdfHash: String? = null
        private var hashing: Job? = null

        /** The last copy holds the strokes and the text, but not all of the note's other data. */
        var partial = false
            private set

        fun olderThan(ms: Long): Boolean = file.let { it == null || !it.isFile || System.currentTimeMillis() - it.lastModified() > ms }

        /** False when the copy could not be stored, or not with all of the note: then the note may not be left for it. */
        suspend fun write(note: OpenNote, text: String, document: ch.fasrv.fanotes.ink.InkDocument): Boolean =
            withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                val target = file ?: graph.noteRecovery.newFile(note.path)
                partial = false
                runCatching { graph.noteRecovery.write(note.path, text, document, isoNow(), note.payload, target, ch.fasrv.fanotes.vault.NoteMark.of(note, pdfHash)) { partial = true } }
                    .onSuccess { file = target; addPdfHash(note, target) }.isSuccess && !partial
            }

        /** Which PDF the ink belongs to. The copy is whole already, and nothing waits for this. */
        private fun addPdfHash(note: OpenNote, target: File) {
            if (note.kind != NoteKind.PDF) return
            val earlier = hashing
            hashing = viewModelScope.launch(Dispatchers.IO) {
                earlier?.join()
                val hash = ch.fasrv.fanotes.vault.notePdfHash(graph.vault, note) ?: return@launch
                pdfHash = hash
                graph.noteRecovery.addPdfHash(target, hash)
            }
        }

        /** All of the work is in the note: only the copy written for this opening goes. */
        suspend fun saved() {
            val own = file ?: return
            file = null
            withContext(Dispatchers.IO) { own.delete() }
        }
    }

    private var workCopy = WorkCopy()
    private var splitWorkCopy = WorkCopy()

    /** Up to which edit ([editRevision]) the work of a left note is in its recovery copy: an autosave of it that fails later says nothing. */
    private var takenOver = -1

    private fun workKept(title: String) = ch.fasrv.fanotes.desk.chromeFormat(WORK_KEPT_NOTICE, title) { ch.fasrv.fanotes.desk.ChromeText.ui(it) }

    /** The note that was given up to its recovery copy, until another one is shown. */
    private var keptAway: String? = null

    /**
     * Saves the shown note before the editor leaves it. A note that cannot be saved does not hold the user: once a
     * fresh copy with all of the work is stored, it may be left. Throws when the note has to stay.
     */
    private suspend fun saveToLeave() {
        sheetsWritten()
        try {
            saveNow()
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: Exception) {
            while (true) {
                val note = open.value ?: throw error
                val revision = editRevision
                if (!workCopy.write(note, markdown.value, session.document)) throw if (workCopy.partial) error else IllegalStateException(WORK_NOT_KEPT_NOTICE)
                if (open.value?.path != note.path) throw error
                if (revision != editRevision) continue
                saveJob?.cancel()
                keptAway = note.path
                dirty = false
                unsaved.value = false
                graph.busy.clear(EDITOR_BUSY_OWNER)
                saveErrorNotice = null
                takenOver = revision
                message.value = workKept(note.title)
                break
            }
        }
        // A worksheet edit is not part of the note's recovery copy.
        finishSheetEdits()
    }

    /** The note given up to its copy is still shown after all (the other one did not open): its work is unsaved again. */
    private fun stayWithKept() {
        val kept = keptAway ?: return
        keptAway = null
        if (open.value?.path == kept) noteChanged(false)
    }

    /** [saveToLeave] for the split. False: its note has to stay. */
    private suspend fun leaveSplit(): Boolean {
        try {
            flushSplitNow()
            return true
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: Exception) {
            while (true) {
                val note = splitNote ?: return true
                val generation = splitSaveGeneration
                if (!splitWorkCopy.write(note, splitMarkdown.value, splitSession.document)) {
                    message.value = if (splitWorkCopy.partial) SAVE_FAILED_NOTICE else WORK_NOT_KEPT_NOTICE
                    scheduleSplitSave()
                    return false
                }
                if (generation != splitSaveGeneration) continue
                splitUnsaved.value = false
                message.value = workKept(note.title)
                return true
            }
        }
    }

    private val conflictCopies = HashMap<String, Int>()

    /** How many saves of the note [path] went to a copy because it had changed on disk: [saveNow] returns normally then. */
    internal fun conflictCopies(path: String) = conflictCopies[path] ?: 0

    /**
     * The open note changed on disk since the editor read it, so the save went to [conflictPath] instead (nothing was
     * lost). The editor then shows the note as it is on disk, or the copy when the note itself is gone.
     */
    private suspend fun noteChangedElsewhere(path: String, conflictPath: String, revision: Int) {
        conflictCopies[path] = conflictCopies(path) + 1
        // Edits made while the copy was written are not in it: they stay unsaved and their save makes the next copy.
        dirty = revision != editRevision
        unsaved.value = dirty
        savePhase.value = if (dirty) "saving" else "saved"
        if (!dirty) graph.busy.clear(EDITOR_BUSY_OWNER)
        graph.engine.notifyLocalChange()
        refreshTree()
        message.value = "Diese Notiz wurde inzwischen anderswo geändert. Deine Version liegt in „${conflictPath.substringAfterLast('/')}“."
        if (dirty || open.value?.path != path) return
        val target = if (withContext(Dispatchers.IO) { runCatching { graph.vault.exists(path) }.getOrDefault(false) }) path else conflictPath
        openPath(target, force = true, replacesChangedFile = true)
    }

    /**
     * Saves on pause without blocking the main thread: the save runs in the application scope, so it finishes
     * even when this view model is cleared. The snapshot of the note is taken here, on the main thread.
     */
    fun saveInBackground(): Job {
        inBackground = true
        // Already in the app's storage; here is one more try to get them into the file at once.
        for (copy in listOf(homeworkCopy, calendarCopy)) if (copy.waiting != null) viewModelScope.launch { managedNoteMutex.withLock { saveWaiting(copy) } }
        val jobs = ArrayList<Job>(2)
        // The split's pending edit goes too: its own save waits for the autosave delay in this view model (A-12).
        if (splitUnsaved.value) {
            val note = splitNote
            if (note != null) {
                splitSaveJob?.cancel()
                val generation = ++splitSaveGeneration
                val text = splitMarkdown.value
                val document = splitSession.document
                val copy = splitWorkCopy
                jobs += graph.scope.launch(kotlinx.coroutines.Dispatchers.Main.immediate) {
                    try {
                        writeSplit(note, text, document)
                        if (generation == splitSaveGeneration) {
                            splitUnsaved.value = false
                            copy.saved()
                        }
                    } catch (_: Exception) {
                        copy.write(note, text, document)
                        if (generation == splitSaveGeneration) scheduleSplitSave()
                    }
                }
            }
        }
        if (!dirty && sheetWrites == 0 && pendingBoxText.isEmpty()) {
            jobs += graph.scope.launch { graph.packFanotes() }
            return joinAll(jobs)
        }
        jobs += graph.scope.launch(kotlinx.coroutines.Dispatchers.Main.immediate) {
            try {
                saveNow()
                finishSheetEdits()
            } catch (_: Exception) {
                // The autosave retry loop reports a failing disk; the next edit saves again.
            }
            // A `.fanote` note's edit is in its working copy now: write the archive before the app may be killed.
            withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) { graph.packFanotes() }
        }
        return joinAll(jobs)
    }

    private fun joinAll(jobs: List<Job>): Job = jobs.singleOrNull() ?: graph.scope.launch { jobs.forEach { it.join() } }

    /** Note writes running on an IO thread right now; [awaitDiskWrites] waits for them without needing the main thread. */
    private val diskWrites = DiskWriteGate()

    /**
     * MainActivity.onStop: gives the note write that [saveInBackground] started a moment to reach the disk, at most
     * [timeoutMs] (never longer: no ANR). The wait does not depend on the main thread: the write runs on an IO thread,
     * and the coroutine's own continuation (which needs the main thread) is not awaited. True when no write is left.
     */
    fun awaitDiskWrites(timeoutMs: Long = DiskWriteGate.STOP_WAIT_MS): Boolean = diskWrites.awaitIdle(timeoutMs)

    fun currentFolder(): String = parentFolderOf(open.value?.path.orEmpty())

    /** [make] makes a note and opens it. */
    private fun makeNote(make: suspend () -> Unit) {
        notesInTheMaking += 1
        viewModelScope.launch { try { make() } finally { notesInTheMaking -= 1 } }
    }

    fun createNote(title: String, parent: String = "", onCreated: () -> Unit = {}) {
        makeNote {
            val path = try {
                val paper = ch.fasrv.fanotes.desk.penSettings(deskSettings.value).paper
                withContext(Dispatchers.IO) { graph.store.createMarkdown(parent.trim('/'), title, paper = paper) }
            } catch (error: Exception) {
                message.value = if (error is IllegalStateException) "Eine Notiz mit diesem Namen gibt es schon."
                else ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Notiz konnte nicht erstellt werden.")
                return@makeNote
            }
            onCreated()
            refreshTree()
            openPath(path, force = true)
        }
    }

    fun createNoteIn(parent: String) {
        makeNote {
            val folder = parent.trim('/')
            val path = try {
                val paper = ch.fasrv.fanotes.desk.penSettings(deskSettings.value).paper
                withContext(Dispatchers.IO) { graph.store.createUniqueMarkdown(folder, paper = paper) }
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Notiz konnte nicht erstellt werden.")
                return@makeNote
            }
            openCreatedFolder(folder)
            refreshTree()
            openPath(path, force = true)
            message.value = "Neue Notiz erstellt."
        }
    }

    fun createFolderIn(parent: String) {
        viewModelScope.launch {
            val folder = parent.trim('/')
            try {
                withContext(Dispatchers.IO) { graph.store.createUniqueFolder(folder) }
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Der Ordner konnte nicht erstellt werden.")
                return@launch
            }
            openCreatedFolder(folder)
            refreshTree()
            message.value = if (folder.isEmpty()) {
                "Neuer Ordner erstellt."
            } else {
                "Unterordner in „${folder.substringAfterLast('/')}“ erstellt."
            }
        }
    }

    private fun openCreatedFolder(folder: String) {
        if (folder.isEmpty()) return
        val opened = toggleExpandedFolder(expandedFolders.value, folder, forceOpen = true)
        if (opened == expandedFolders.value) return
        expandedFolders.value = opened
        persistExpandedFolders()
    }

    fun createFolder(title: String, parent: String = "", onCreated: () -> Unit = {}) {
        viewModelScope.launch {
            try {
                val made = withContext(Dispatchers.IO) {
                    val name = ch.fasrv.fanotes.vault.safeNoteName(title)
                    val there = graph.vault.list(parent.trim('/')).any { it.path.trimEnd('/').substringAfterLast('/').equals(name, ignoreCase = true) }
                    if (!there) graph.store.createFolder(parent.trim('/'), title)
                    !there
                }
                if (!made) {
                    message.value = "Einen Ordner mit diesem Namen gibt es schon."
                    return@launch
                }
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Der Ordner konnte nicht erstellt werden.")
                return@launch
            }
            onCreated()
            refreshTree()
        }
    }

    /**
     * Moves or renames [path] while no save of the open or the split note can run, and points those notes at their new
     * place before a save can run again (A-35): an autosave in between would write the old path back.
     */
    private suspend fun relocating(asked: String, move: (String) -> String): Pair<String, String> {
        val hold = graph.noteGate.hold(setOf(asked) + editorFiles(asked))
        relocationsRunning.value += 1
        try {
            val path = withContext(Dispatchers.IO) { hold.take(); placeNow(asked) }
            return path to relocatingHeld(path) { move(path) }
        } finally {
            relocationsRunning.value -= 1
            hold.release()
        }
    }

    /** Where the entry [path] of the shown tree is: a note converted since the tree was read has a new name (see NoteGate.placeOf). */
    private fun placeNow(path: String): String = graph.noteGate.placeOf(graph.vault, path) ?: throw ch.fasrv.fanotes.vault.ShownEntryGone()

    /** Says why an entry was not changed. One that is gone from its place also needs a new list. */
    private suspend fun entryNotChanged(error: Exception, fallback: String) {
        if (error is ch.fasrv.fanotes.vault.ShownEntryGone) loadTree()
        message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, fallback)
    }

    private suspend fun relocatingHeld(path: String, move: () -> String): String {
        if (open.value?.path?.let { isSelfOrInside(it, path) } == true) saveNow()
        if (splitPath.value?.let { isSelfOrInside(it, path) } == true) flushSplitNow()
        return saveMutex.withLock {
            splitSaveMutex.withLock {
                val next = withContext(Dispatchers.IO) { move() }
                if (next != path) {
                    relocations += path to next
                    open.value?.let { note ->
                        remapPath(note.path, path, next)?.let { moved -> open.value = note.copy(path = moved, title = ch.fasrv.fanotes.vault.titleOf(moved)) }
                    }
                    noteTextFieldBase = noteTextFieldBase?.let { (base, fields) -> (remapPath(base, path, next) ?: base) to fields }
                    splitTextFieldBase = splitTextFieldBase?.let { (base, fields) -> (remapPath(base, path, next) ?: base) to fields }
                    splitNote?.let { note ->
                        remapPath(note.path, path, next)?.let { moved ->
                            splitNote = note.copy(path = moved, title = ch.fasrv.fanotes.vault.titleOf(moved))
                            splitPath.value = moved
                        }
                    }
                    publishOpenNotes()
                    if (dirty) publishBusy()
                }
                next
            }
        }
    }

    /** Renames a note or folder. A name the desktop refuses is refused here with the same words, never quietly changed. */
    fun rename(asked: String, title: String) {
        treeNameRefusal(title)?.let {
            message.value = it
            return
        }
        viewModelScope.launch {
            val (path, next) = try {
                relocating(asked) { graph.store.rename(it, title) }
            } catch (error: Exception) {
                entryNotChanged(error, "Umbenennen ist fehlgeschlagen.")
                return@launch
            }
            if (next != path) {
                moveReferences(path, next)
            }
            loadTree()
            keptCopyNotice()?.let { message.value = it }
        }
    }

    /** Names the conflict copy a change kept first (FANOTE_FORMAT.md 11.6), or null. */
    private fun keptCopyNotice(): String? = graph.store.takeKeptCopies().lastOrNull()?.let {
        ch.fasrv.fanotes.desk.chromeFormat(ch.fasrv.fanotes.vault.KEPT_COPY_NOTICE, shownEntryName(it)) { text -> ch.fasrv.fanotes.desk.ChromeText.ui(text) }
    }

    private fun withKeptCopy(said: String): String = keptCopyNotice()?.let { "${ch.fasrv.fanotes.desk.ChromeText.ui(said)} $it" } ?: said

    fun refuseNoteDownload() {
        message.value = NOTE_DOWNLOAD_REFUSED
    }

    fun saveNoteCopy(path: String, uri: Uri) {
        if (!ch.fasrv.fanotes.desk.noteCanDownload(path)) {
            message.value = NOTE_DOWNLOAD_REFUSED
            return
        }
        viewModelScope.launch {
            message.value = withContext(Dispatchers.IO) {
                runCatching {
                    val bytes = graph.vault.read(path) ?: error(NOTE_DOWNLOAD_MISSING)
                    val stream = getApplication<Application>().contentResolver.openOutputStream(uri, "wt")
                        ?: error(NOTE_DOWNLOAD_MISSING)
                    stream.use { it.write(bytes) }
                    NOTE_DOWNLOAD_SAVED
                }.getOrElse { error ->
                    if (error.message == NOTE_DOWNLOAD_MISSING) NOTE_DOWNLOAD_MISSING else NOTE_DOWNLOAD_REFUSED
                }
            }
        }
    }

    fun exportOpenNotePdf(uri: Uri) {
        val note = open.value
        if (note == null) {
            message.value = PDF_EXPORT_NEEDS_NOTE
            return
        }
        val visible = markdownWithFolds(markdown.value, foldedHeadings.value)
        val document = session.document
        val pages = backdrop.value
        val boxes = worksheetBoxes.value
        val marks = worksheetHighlights.value
        val links = noteLinks.value
        // A box folded away in a collapsed section stays out of the print, as on screen.
        val folded = ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds(document)
        val textFields = noteTextFields.value.filter { it.id !in folded }
        viewModelScope.launch {
            message.value = withContext(Dispatchers.IO) {
                runCatching {
                    // Rendered first: opening the target with "wt" truncates it, so a failure while rendering must not
                    // leave the user's earlier file empty.
                    val rendered = java.io.ByteArrayOutputStream()
                    val metrics = ch.fasrv.fanotes.desk.editorMetrics(effectiveDesk())
                    run {
                        writeNotePdf(
                            rendered, visible, document, pages, boxes, marks, links,
                            fontSizePx = metrics.fontSizePx.toFloat(),
                            lineHeight = metrics.lineHeight.toFloat(),
                            contentWidthPx = ch.fasrv.fanotes.desk.effectiveContentWidth(
                                metrics.contentWidthPx,
                                document.sourceWidth.toFloat(),
                                metrics.readableLineLength,
                            ),
                            smoothing = ch.fasrv.fanotes.desk.penSettings(deskSettings.value).smoothing.toFloat(),
                            editorTypeface = loadEditorTypeface(getApplication(), metrics.editorFontId),
                            showLineNumbers = metrics.showLineNumbers,
                            textFields = textFields,
                        )
                    }
                    val stream = getApplication<Application>().contentResolver.openOutputStream(uri, "wt")
                        ?: error(PDF_EXPORT_FAILED)
                    stream.use { rendered.writeTo(it) }
                    PDF_EXPORT_SAVED
                }.getOrElse { PDF_EXPORT_FAILED }
            }
        }
    }

    fun dropTreeEntry(path: String, sourceIsFolder: Boolean, destFolder: String) {
        if (!canDropEntry(path, sourceIsFolder, destFolder)) return
        if (destFolder.isNotEmpty()) {
            val opened = toggleExpandedFolder(expandedFolders.value, destFolder, forceOpen = true)
            if (opened != expandedFolders.value) {
                expandedFolders.value = opened
                persistExpandedFolders()
            }
        }
        moveEntry(path, destFolder)
    }

    fun moveEntry(path: String, destFolder: String) {
        viewModelScope.launch { moveEntryNow(path, destFolder)?.let { showMoved(listOf(it), destFolder) } }
    }

    /** The entries of the last move, as long as its way back is offered. */
    private var movedEntries: List<MovedEntry> = emptyList()

    /** Says where the entries went and offers the way back. */
    private fun showMoved(moved: List<MovedEntry>, destFolder: String) {
        val done = moved.filter { it.from != it.to }
        val first = done.firstOrNull() ?: return
        val ui = { text: String -> ch.fasrv.fanotes.desk.ChromeText.ui(text) }
        val name = shownEntryName(first.to)
        val notice = withKeptCopy(when {
            done.size > 1 -> ch.fasrv.fanotes.desk.chromeFormat("{1} Einträge verschoben.", "${done.size}", translate = ui)
            destFolder.isEmpty() -> ch.fasrv.fanotes.desk.chromeFormat("„{1}“ in die oberste Ebene verschoben.", name, translate = ui)
            else -> ch.fasrv.fanotes.desk.chromeFormat("„{1}“ nach „{2}“ verschoben.", name, destFolder.substringAfterLast('/'), translate = ui)
        })
        // One that got another name, because its own was taken there, would not come back under its old one.
        if (done.any { it.from.substringAfterLast('/') != it.to.substringAfterLast('/') }) {
            message.value = notice
            return
        }
        movedEntries = done
        offerUndo(notice) { viewModelScope.launch { takeMoveBack(done) } }
    }

    /** The way back, the last one first. One that cannot go stays where it is and is named; it keeps none of the others. */
    private suspend fun takeMoveBack(items: List<MovedEntry>) {
        val vault = graph.vaultId
        val left = mutableListOf<NotBack>()
        val renamed = mutableListOf<Pair<String, String>>()
        var back = 0
        // The list as it is on the disk now: the old folder can have gone meanwhile. Every move reads it again.
        relocationsRunning.first { it == 0 }
        loadTree()
        for (item in items.asReversed()) {
            // While one runs it is not known what is where (see relocationsRunning).
            if (relocationsRunning.value != 0) {
                relocationsRunning.first { it == 0 }
                loadTree()
            }
            if (graph.vaultId != vault) return
            val now = item.now(relocations)
            val name = shownEntryName(now)
            val at = parentOf(now)
            val folder = item.folder(relocations)
            if (item.lost || withContext(Dispatchers.IO) { graph.noteGate.placeOf(graph.vault, now) } == null) {
                left += NotBack(name, at, NotBackReason.GONE)
                continue
            }
            if (folder == at) {
                back += 1
                continue
            }
            if (folder.isNotEmpty() && !inTree(folder)) {
                left += NotBack(name, at, NotBackReason.FOLDER, folder)
                continue
            }
            message.value = null
            val moved = moveEntryNow(now, folder)
            if (moved == null) {
                left += NotBack(name, at, NotBackReason.FAILED, reason = message.value)
                continue
            }
            back += 1
            if (shownEntryName(moved.from) != shownEntryName(moved.to)) renamed += name to shownEntryName(moved.to)
        }
        message.value = moveBackNotice(left, renamed, back)
    }

    private fun inTree(path: String): Boolean {
        fun within(nodes: List<VaultNode>): Boolean = nodes.any { it.path == path || within(it.children) }
        return within(tree.value)
    }

    /** The places before and after, or null when it did not move (a message says why). */
    private suspend fun moveEntryNow(asked: String, destFolder: String): MovedEntry? {
        val (path, next) = try {
            relocating(asked) { graph.store.moveEntry(it, destFolder) }
        } catch (error: Exception) {
            entryNotChanged(error, "Verschieben ist fehlgeschlagen.")
            return null
        }
        val moved = MovedEntry(path, next, relocations.size)
        if (next != path) {
            moveReferences(path, next)
        }
        loadTree()
        return moved
    }

    /** Moves every picked entry (notes inside a picked folder travel with it) one after the other. */
    fun moveEntries(paths: Collection<String>, destFolder: String) {
        val roots = ch.fasrv.fanotes.desk.treeSelectionRoots(paths.toSet())
            .filter { ch.fasrv.fanotes.desk.bulkMoveNeeded(it, destFolder) && !isSelfOrInside(destFolder, it) }
        if (roots.isEmpty()) return
        viewModelScope.launch {
            val moved = mutableListOf<MovedEntry>()
            for (path in roots) moved += moveEntryNow(path, destFolder) ?: break
            if (moved.isNotEmpty()) {
                if (destFolder.isNotEmpty()) {
                    val opened = toggleExpandedFolder(expandedFolders.value, destFolder, forceOpen = true)
                    if (opened != expandedFolders.value) {
                        expandedFolders.value = opened
                        persistExpandedFolders()
                    }
                }
                // One that did not move has said why.
                if (moved.size == roots.size) showMoved(moved, destFolder)
            }
        }
    }

    fun delete(path: String) {
        viewModelScope.launch { trashNow(path, announce = true) }
    }

    /** Moves one entry to the trash; false when saving or trashing failed (a message is set). */
    private suspend fun trashNow(asked: String, announce: Boolean): Boolean {
        val hold = graph.noteGate.hold(setOf(asked) + editorFiles(asked))
        relocationsRunning.value += 1
        try {
            val path = try {
                withContext(Dispatchers.IO) { hold.take(); placeNow(asked) }
            } catch (error: Exception) {
                undoTrash.value = null
                entryNotChanged(error, "Der Eintrag konnte nicht in den Papierkorb verschoben werden.")
                return false
            }
            return trashHeld(path, announce)
        } finally {
            relocationsRunning.value -= 1
            hold.release()
        }
    }

    private suspend fun trashHeld(path: String, announce: Boolean): Boolean {
        run {
            if (open.value?.path?.let { isSelfOrInside(it, path) } == true) {
                try {
                    saveNow()
                } catch (error: Exception) {
                    undoTrash.value = null
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Verschieben abgebrochen: die letzten Änderungen konnten nicht gespeichert werden.")
                    return false
                }
            }
            if (splitPath.value?.let { isSelfOrInside(it, path) } == true) {
                try {
                    flushSplitNow()
                } catch (error: Exception) {
                    undoTrash.value = null
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Verschieben abgebrochen: die letzten Änderungen konnten nicht gespeichert werden.")
                    return false
                }
            }
            val item = try {
                withContext(Dispatchers.IO) {
                    graph.store.trashEntry(path, java.util.UUID.randomUUID().toString(), isoNow())
                }
            } catch (error: Exception) {
                undoTrash.value = null
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Der Eintrag konnte nicht in den Papierkorb verschoben werden.")
                // Whatever the store did before it failed, the sidebar shows what is on disk now.
                runCatching { loadTree() }
                return false
            }
            detachTrashed(path)
            if (ch.fasrv.fanotes.desk.dropFolderColors(folderColors.value, path) != folderColors.value) {
                changeFolderColors { ch.fasrv.fanotes.desk.dropFolderColors(it, path) }
            }
            forgetPaperCamerasUnder(path)
            loadTree()
            graph.engine.notifyLocalChange()
            persistWorkspace()
            if (trashOpen.value) trashItems.value = withContext(Dispatchers.IO) { graph.store.listTrash() }
            if (announce) {
                val notice = withKeptCopy(ch.fasrv.fanotes.vault.TRASH_NOTICE)
                if (notice == ch.fasrv.fanotes.vault.TRASH_NOTICE) { undoTrash.value = item; message.value = notice }
                else offerUndo(notice) { undoTrash.value = item; undoLastTrash() }
            }
        }
        return true
    }

    /** Trashes every picked entry. One notice for the batch; the trash dialog restores them. */
    fun deleteEntries(paths: Collection<String>) {
        val roots = ch.fasrv.fanotes.desk.treeSelectionRoots(paths.toSet())
        if (roots.isEmpty()) return
        viewModelScope.launch {
            var done = 0
            for (path in roots) if (trashNow(path, announce = false)) done += 1 else break
            if (done > 0) {
                undoTrash.value = null
                if (done == roots.size) message.value = withKeptCopy(ch.fasrv.fanotes.desk.bulkTrashNotice(done))
            }
        }
    }

    fun askDeleteEntries(paths: Collection<String>) {
        val roots = ch.fasrv.fanotes.desk.treeSelectionRoots(paths.toSet())
        if (roots.isEmpty()) return
        askConfirm(
            ch.fasrv.fanotes.desk.PendingConfirm("In den Papierkorb", ch.fasrv.fanotes.desk.bulkDeleteMessage(roots.size), "Verschieben"),
        ) { deleteEntries(roots) }
    }

    private fun detachTrashed(path: String) {
        noteTrail.value = forgetNoteHistory(noteTrail.value, path)
        openTabs.value = openTabs.value.filterNot { isSelfOrInside(it, path) }
        pinnedTabs.value = pinnedTabs.value.filterNot { isSelfOrInside(it, path) }.toSet()
        closedTabs.value = closedTabs.value.filterNot { isSelfOrInside(it, path) }
        tagIndex.value = tagIndex.value.filterKeys { !isSelfOrInside(it, path) }
        if (deskSettings.value["last-open"]?.let { isSelfOrInside(it, path) } == true) updateDesk("last-open", "")
        if (splitPath.value?.let { isSelfOrInside(it, path) } == true) {
            turnSplit(keep = false)
            splitPath.value = null
            splitNote = null
            splitMarkdown.value = ""
            splitUnsaved.value = false
        }
        if (shownPath()?.let { isSelfOrInside(it, path) } == true) {
            turnPage(keep = false)
            open.value = null
            unloaded.value = null
            markdown.value = ""
            foldedHeadings.value = emptySet()
            session.replace(newInkDocument("Note", "dots", isoNow()))
            // The note is in the trash: an edit made while it was moved is not saved, so no "unsaved" state may stay.
            dirty = false
            unsaved.value = false
            savePhase.value = "saved"
            graph.busy.clear(EDITOR_BUSY_OWNER)
            openTabs.value.firstOrNull()?.let { openPath(it, force = true) }
        }
    }

    private suspend fun flushSplitNow() {
        sheetsWritten()
        splitSaveJob?.cancel()
        splitSaveGeneration += 1
        var rounds = 0
        while (splitUnsaved.value) {
            val note = splitNote ?: return
            // Whoever asked for the flush leaves or moves the note next: that does not happen while work is unsaved.
            if (++rounds > SAVE_ROUNDS) throw IllegalStateException(SAVE_FAILED_NOTICE)
            val generation = splitSaveGeneration
            writeSplit(note, splitMarkdown.value, splitSession.document)
            // Work done during the write is in the next round.
            if (generation == splitSaveGeneration) {
                splitUnsaved.value = false
                splitWorkCopy.saved()
            }
        }
        splitSaveJob?.cancel()
    }

    private val splitSaveMutex = Mutex()

    /** Set while the files of a conflict change under the split ([resolveConflict]): its saves wait for the end. */
    private var splitChoice: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    /** How often the split's unsaved work went into the copy of such a choice. */
    private var splitWorkTaken = 0

    /** Every move and rename of this run, old to new path, in order (see [writeSplit]). */
    private val relocations = ArrayList<Pair<String, String>>()

    /**
     * Moves, renames and trashings that run now: their files can be in the new place while [relocations] does not have it
     * yet, or be about to go. Whoever has to know what is where waits for 0.
     */
    private val relocationsRunning = MutableStateFlow(0)

    /**
     * Writes the split note's edit, one save at a time and never cancelled halfway. A note whose files changed since
     * the split read them (sync, another app) is not written over: the edit goes to a conflict copy, and the split
     * shows the note as it is on disk again. Throws when nothing could be written.
     */
    private suspend fun writeSplit(asked: OpenNote, text: String, document: ch.fasrv.fanotes.ink.InkDocument, reloadOnConflict: Boolean = true) {
        splitChoice?.let { choice ->
            val taken = splitWorkTaken
            choice.await()
            // The work is in the conflict copy, and the pane shows the chosen version: this older text may not go over it.
            if (taken != splitWorkTaken) return
        }
        splitAutosaveLimit.taken()
        val known = relocations.size
        withContext(kotlinx.coroutines.NonCancellable) {
            splitSaveMutex.withLock {
                // Renamed or moved while this save waited for its turn: the work belongs to the note, not to its old name.
                val path = relocations.drop(known).fold(asked.path) { at, (from, to) -> remapPath(at, from, to) ?: at }
                val note = if (path == asked.path) asked else asked.copy(path = path, title = ch.fasrv.fanotes.vault.titleOf(path))
                val current = splitNote?.takeIf { it.path == note.path } ?: note
                // The boxes as last read or saved: a fold moved some in the payload, and the disk may hold newer typing.
                val base = splitTextFieldBase?.takeIf { it.first == current.path }?.second
                try {
                    val saveBegan = android.os.SystemClock.elapsedRealtime()
                    val saved = withContext(Dispatchers.IO) {
                        graph.store.save(current.copy(markdown = text), pdfLayouts.saved(graph.vault, current, document), text, textFieldBase = base, guardDisk = true)
                    }
                    splitAutosaveLimit.wrote(android.os.SystemClock.elapsedRealtime() - saveBegan)
                    // The split may have been closed or switched to another note while the file was written.
                    val live = splitNote
                    if (live?.path == note.path) {
                        splitTextFieldBase = saved.path to ch.fasrv.fanotes.desk.parseNoteTextFields(saved.payload.array("textFields"))
                        // A fold during the write moved boxes after this save read them: those places stay for the next save.
                        splitNote = if (live.payload === current.payload) saved else saved.copy(
                            payload = ch.fasrv.fanotes.desk.writeNoteTextFields(
                                saved.payload,
                                ch.fasrv.fanotes.desk.mergeNoteTextFields(
                                    ch.fasrv.fanotes.desk.parseNoteTextFields(current.payload.array("textFields")),
                                    ch.fasrv.fanotes.desk.parseNoteTextFields(live.payload.array("textFields")),
                                    ch.fasrv.fanotes.desk.parseNoteTextFields(saved.payload.array("textFields")),
                                ),
                            ),
                        )
                    }
                } catch (error: ch.fasrv.fanotes.vault.NoteChangedOnDiskException) {
                    message.value = "„${note.title}“ wurde inzwischen anderswo geändert. Deine Version liegt in „${error.conflictPath.substringAfterLast('/')}“."
                    refreshTree()
                    // The edit is safe in the copy: the split shows the note as it is on disk, unless newer typing waits.
                    if (splitPath.value == note.path && splitMarkdown.value == text && splitSession.document === document) {
                        splitSaveGeneration += 1
                        splitUnsaved.value = false
                        // A switch to another split note goes on by itself: a reload here would cancel it.
                        if (reloadOnConflict) reloadSplit(note.path)
                    }
                }
                if (splitPath.value != note.path || splitNote?.path != note.path) graph.busy.clear(SPLIT_BUSY_OWNER)
                graph.engine.notifyLocalChange()
            }
        }
    }

    fun openRecoveryCopies() {
        paletteOpen.value = false
        viewModelScope.launch { recoveryCopies.value = withContext(Dispatchers.IO) { graph.noteRecovery.list() } }
    }

    fun closeRecoveryCopies() {
        recoveryCopies.value = null
    }

    private suspend fun refreshRecoveryCopies() {
        val copies = withContext(Dispatchers.IO) { graph.noteRecovery.list() }
        if (recoveryCopies.value != null) recoveryCopies.value = copies
    }

    /** Puts the work of [copy] into a new note and shows it. The copy stays until the user deletes it. */
    fun restoreRecoveryCopy(copy: ch.fasrv.fanotes.vault.RecoveryCopy) {
        if (restoringCopy.value != null) return
        restoringCopy.value = copy.file
        viewModelScope.launch {
            val restored = try {
                // Not cut short when this screen goes away: the new note is whole or not there.
                withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                    val ui = ch.fasrv.fanotes.desk.ChromeText::ui
                    val work = graph.noteRecovery.read(copy)
                    // The new note is written in several steps: no conversion of it in between.
                    graph.noteGate.holdingAll {
                        ch.fasrv.fanotes.vault.restoreRecoveredWork(graph.store, graph.vault, work, ui("(wiederhergestellt)"), ui("Unbekannte Notiz"))
                    }
                }
            } catch (_: ch.fasrv.fanotes.vault.NothingToRestoreException) {
                message.value = RECOVERY_NOTHING_NOTICE
                return@launch
            } catch (_: ch.fasrv.fanotes.famd.FamdTooLargeException) {
                message.value = RECOVERY_NO_NOTE_NOTICE
                return@launch
            } catch (_: OutOfMemoryError) {
                message.value = RECOVERY_NO_MEMORY_NOTICE
                return@launch
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Sicherungskopie konnte nicht geöffnet werden.")
                refreshRecoveryCopies()
                return@launch
            } finally {
                restoringCopy.value = null
            }
            closeRecoveryCopies()
            loadTree()
            graph.engine.notifyLocalChange()
            openPath(restored.path)
            destination.value = "notes"
            message.value = if (restored.complete) RECOVERY_RESTORED_NOTICE else RECOVERY_PARTIAL_NOTICE
        }
    }

    fun askDeleteRecoveryCopy(copy: ch.fasrv.fanotes.vault.RecoveryCopy) {
        val ui = ch.fasrv.fanotes.desk.ChromeText::ui
        val name = copy.path?.let { ch.fasrv.fanotes.vault.titleOf(it) } ?: ui("Unbekannte Notiz")
        val question = ch.fasrv.fanotes.vault.recoveryDeleteMessage(name, copy.size) { ui(it) }
        askConfirm(ch.fasrv.fanotes.desk.PendingConfirm("Sicherungskopie löschen", question, "Löschen")) {
            viewModelScope.launch {
                val deleted = withContext(Dispatchers.IO) { graph.noteRecovery.delete(copy) }
                refreshRecoveryCopies()
                message.value = if (deleted) "Sicherungskopie gelöscht." else "Die Sicherungskopie wurde nicht gelöscht: Sie hat sich inzwischen geändert."
            }
        }
    }

    fun openTrash() {
        paletteOpen.value = false
        trashOpen.value = true
        viewModelScope.launch {
            trashItems.value = withContext(Dispatchers.IO) { graph.store.listTrash() }
        }
    }

    fun closeTrash() {
        trashOpen.value = false
    }

    fun undoLastTrash() {
        val item = undoTrash.value ?: return
        undoTrash.value = null
        message.value = null
        restoreTrash(item.id, item)
    }

    fun restoreTrash(id: String, known: ch.fasrv.fanotes.vault.TrashItem? = trashItems.value.find { it.id == id }) {
        viewModelScope.launch {
            val restored = try {
                // No note is converted until all files of this one are back.
                withContext(Dispatchers.IO) { graph.noteGate.holdingAll { graph.store.restoreTrash(id) } }
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Wiederherstellen ist fehlgeschlagen.")
                return@launch
            }
            undoTrash.value = null
            loadTree()
            graph.engine.notifyLocalChange()
            if (trashOpen.value) trashItems.value = withContext(Dispatchers.IO) { graph.store.listTrash() }
            if (known?.folder != true) {
                openPath(restored)
                destination.value = "notes"
            }
            val name = known?.name ?: restored.substringAfterLast('/').substringBeforeLast('.')
            message.value = ch.fasrv.fanotes.vault.trashRestoredNotice(name)
        }
    }

    fun askPurgeTrash(id: String) {
        val name = trashItems.value.find { it.id == id }?.name ?: return
        askConfirm(
            ch.fasrv.fanotes.desk.PendingConfirm("Endgültig löschen", ch.fasrv.fanotes.vault.trashPurgeMessage(name), "Löschen"),
        ) {
            viewModelScope.launch {
                withContext(Dispatchers.IO) { graph.store.purgeTrash(id) }
                trashItems.value = withContext(Dispatchers.IO) { graph.store.listTrash() }
                if (undoTrash.value?.id == id) undoTrash.value = null
                message.value = ch.fasrv.fanotes.vault.TRASH_PURGED_NOTICE
            }
        }
    }

    fun askEmptyTrash() {
        val count = trashItems.value.size
        if (count == 0) {
            message.value = "Der Papierkorb ist leer."
            return
        }
        viewModelScope.launch {
            val hidden = withContext(Dispatchers.IO) { graph.store.hiddenTrash() }
            val question = ch.fasrv.fanotes.vault.trashEmptyMessage(count, hidden) { ch.fasrv.fanotes.desk.ChromeText.ui(it) }
            askConfirm(ch.fasrv.fanotes.desk.PendingConfirm("Papierkorb leeren", question, "Löschen")) {
                viewModelScope.launch {
                    withContext(Dispatchers.IO) { graph.store.emptyTrash() }
                    trashItems.value = emptyList()
                    undoTrash.value = null
                    message.value = ch.fasrv.fanotes.vault.TRASH_EMPTY_NOTICE
                }
            }
        }
    }

    fun duplicateNote(path: String? = open.value?.path) {
        if (path.isNullOrBlank()) {
            message.value = "Öffne zuerst eine Notiz."
            return
        }
        viewModelScope.launch {
            if (open.value?.path == path) {
                try {
                    saveNow()
                } catch (error: Exception) {
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Kopie konnte nicht erstellt werden.")
                    return@launch
                }
            }
            val created = try {
                withContext(Dispatchers.IO) { graph.noteGate.holding(path) { graph.store.duplicateNote(placeNow(path)) } }
            } catch (error: Exception) {
                entryNotChanged(error, "Die Kopie konnte nicht erstellt werden.")
                return@launch
            }
            loadTree()
            graph.engine.notifyLocalChange()
            openPath(created)
            destination.value = "notes"
            message.value = ch.fasrv.fanotes.vault.DUPLICATE_NOTICE
        }
    }

    fun insertDateStamp(withTime: Boolean = false) {
        val note = open.value
        if (note == null || note.kind != NoteKind.MARKDOWN) {
            message.value = ch.fasrv.fanotes.vault.STAMP_NEEDS_MARKDOWN
            return
        }
        if (!showText.value) {
            message.value = ch.fasrv.fanotes.vault.STAMP_NEEDS_KEYBOARD
            return
        }
        val clock = java.time.LocalDateTime.now()
        stampRequest.value = ch.fasrv.fanotes.vault.formatNoteStamp(
            deskSettings.value["date-format"].orEmpty(),
            clock.toLocalDate(),
            withTime = withTime,
            time = clock.toLocalTime(),
        )
    }

    fun consumeStamp() {
        stampRequest.value = null
    }

    /** One shot for Ctrl+Enter and the command list. Two requests before the editor runs still apply once. */
    fun requestToggleTask() {
        taskToggleRequest.value = taskToggleRequest.value + 1
    }

    fun takeTaskToggle(): Boolean {
        val token = taskToggleRequest.value
        if (token == consumedTaskToggle) return false
        consumedTaskToggle = token
        return true
    }

    fun recentNotePaths(limit: Int = 5): List<String> {
        val existing = flatNotes().map { it.path }.toSet()
        return ch.fasrv.fanotes.vault.recentNotePaths(noteTrail.value.entries, { it in existing }, limit, open.value?.path)
    }

    fun toggleAllFolders() {
        val folders = mutableListOf<String>()
        fun walk(nodes: List<VaultNode>) {
            for (node in nodes) {
                if (node.kind != NoteKind.FOLDER) continue
                folders += node.path
                walk(node.children)
            }
        }
        walk(tree.value)
        expandedFolders.value = ch.fasrv.fanotes.vault.nextExpandedFolders(expandedFolders.value, folders)
        persistExpandedFolders()
    }

    fun importBytes(name: String, bytes: ByteArray, pdf: Boolean, mime: String = "") {
        viewModelScope.launch {
            val note = open.value
            if (!pdf) {
                if (note == null) {
                    message.value = "Öffne zuerst eine Notiz, dann Bild einfügen."
                    return@launch
                }
                if (note.kind != NoteKind.MARKDOWN) {
                    message.value = "Arbeitsblätter gehören in normale Notizen. Eine PDF-Notiz ist bereits das Dokument selbst."
                    return@launch
                }
                val imageMime = mime.ifBlank { if (name.endsWith(".png", true)) "image/png" else "image/jpeg" }
                val stored = try {
                    withContext(Dispatchers.IO) { graph.store.storeImageWorksheet(name, bytes, imageMime) }
                } catch (error: Exception) {
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Bild konnte nicht eingefügt werden.")
                    return@launch
                }
                attachStoredWorksheet(note, stored, "„${stored.title}“ liegt auf dem Blatt.")
                return@launch
            }
            importPdfNote(null, name, bytes)
        }
    }

    /**
     * Puts a stored worksheet into the note the import was started for. The import suspends on IO; when the user
     * opened another note meanwhile, the worksheet goes into the original note's file, never into the editor state
     * of the note on screen (that would save one note's text under another note's path).
     */
    /**
     * A note with a worksheet and no ink yet shows the text its first save will write, so the sheet does not move away
     * from that ink when the note is opened again. Nothing is written by opening; a note that has ink stays as it is.
     */
    private fun sheetsStay(note: OpenNote): OpenNote =
        if (note.kind != NoteKind.MARKDOWN || note.document.strokes.isNotEmpty()) note
        else note.copy(markdown = ch.fasrv.fanotes.famd.withSheetInkMarker(note.markdown, note.inkId))

    private suspend fun attachStoredWorksheet(startedFor: OpenNote, stored: ch.fasrv.fanotes.vault.NoteStore.StoredWorksheet, done: String) {
        val current = open.value
        val route = ch.fasrv.fanotes.desk.noteEditRoute(current?.path, startedFor.path, splitPath = splitPath.value)
        if (route == ch.fasrv.fanotes.desk.NoteEditRoute.SPLIT_NOTE) {
            val held = splitNote
            if (held != null && held.path == startedFor.path) {
                val next = ch.fasrv.fanotes.famd.attachWorksheetToOpenNote(splitMarkdown.value, stored.id, held.inkId)
                splitMarkdown.value = next
                val updated = held.copy(markdown = next, worksheets = ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown(next))
                splitNote = updated
                refreshSplitBackdrop(updated)
                splitChanged()
                message.value = done
                graph.engine.notifyLocalChange()
                return
            }
        }
        if (current != null && route == ch.fasrv.fanotes.desk.NoteEditRoute.OPEN_NOTE) {
            val next = ch.fasrv.fanotes.famd.attachWorksheetToOpenNote(markdown.value, stored.id, current.inkId)
            markdown.value = next
            val updated = current.copy(markdown = next, worksheets = ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown(next))
            open.value = updated
            loadBackdrop(updated)
            refreshOverlays()
            noteChanged()
            message.value = done
            graph.engine.notifyLocalChange()
            return
        }
        try {
            withContext(Dispatchers.IO) { graph.store.attachWorksheetOnDisk(startedFor.path, stored.id) }
        } catch (error: Exception) {
            message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Arbeitsblatt konnte nicht eingefügt werden.")
            return
        }
        message.value = done
        graph.engine.notifyLocalChange()
    }

    /** Desktop PDF import: the file becomes a note in the chosen folder, or the default folder. */
    fun importPdfNote(parent: String?, name: String, bytes: ByteArray) {
        viewModelScope.launch {
            val folder = ch.fasrv.fanotes.desk.pdfNoteImportParent(parent, defaultCreateFolder())
            val path = try {
                withContext(Dispatchers.IO) { graph.store.importUniquePdf(folder, name, bytes) }
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das PDF konnte nicht als Notiz importiert werden.")
                return@launch
            }
            openCreatedFolder(folder)
            refreshTree()
            openPath(path, force = true)
            message.value = ch.fasrv.fanotes.desk.pdfNoteImportMessage(path)
            graph.engine.notifyLocalChange()
        }
    }

    /**
     * Desktop „Arbeitsblatt importieren“: a PDF or image, either on the open
     * Markdown note or as a new note in the default folder.
     */
    fun importWorksheetFile(name: String, bytes: ByteArray, mime: String, intoCurrent: Boolean) {
        viewModelScope.launch {
            if (intoCurrent) {
                val note = open.value
                if (note == null) {
                    message.value = "Öffne zuerst eine Notiz oder wähle „Neue Notiz“."
                    return@launch
                }
                if (note.kind != NoteKind.MARKDOWN) {
                    message.value = "Arbeitsblätter gehören in normale Notizen. Eine PDF-Notiz ist bereits das Dokument selbst."
                    return@launch
                }
                val stored = try {
                    withContext(Dispatchers.IO) { graph.store.storeWorksheet(name, bytes, mime) }
                } catch (error: Exception) {
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Arbeitsblatt konnte nicht importiert werden.")
                    return@launch
                }
                attachStoredWorksheet(note, stored, "Arbeitsblatt „${stored.title}“ wurde in die Notiz eingefügt.")
                return@launch
            }
            val path = try {
                val paper = ch.fasrv.fanotes.desk.penSettings(deskSettings.value).paper
                withContext(Dispatchers.IO) {
                    graph.store.importWorksheetNote(defaultCreateFolder(), name, bytes, mime, paper)
                }
            } catch (error: IllegalStateException) {
                message.value = "Eine Notiz mit diesem Namen gibt es schon."
                return@launch
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Arbeitsblatt konnte nicht importiert werden.")
                return@launch
            }
            refreshTree()
            openPath(path, force = true)
            val title = path.substringAfterLast('/').substringBeforeLast('.')
            message.value = "Arbeitsblatt „$title“ wurde als neue Notiz angelegt."
            graph.engine.notifyLocalChange()
        }
    }

    /** Like [readUri] but gives up with [StudyImageTooLarge] once more than [max] bytes arrive. */
    fun readUriCapped(uri: Uri, max: Int): ByteArray? {
        val input = getApplication<Application>().contentResolver.openInputStream(uri) ?: return null
        input.use { stream ->
            val out = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = stream.read(buffer)
                if (n < 0) break
                if (out.size() + n > max) throw StudyImageTooLarge()
                out.write(buffer, 0, n)
            }
            return out.toByteArray()
        }
    }

    /**
     * Reads a picked document on the IO thread (a slow provider must not freeze the UI) with a size cap and hands the bytes
     * to [onBytes] on the main thread. A file over [IMPORT_MAX_BYTES], a refusing provider or low memory gives a notice.
     */
    fun readUriInBackground(uri: Uri, onBytes: (ByteArray) -> Unit) {
        viewModelScope.launch {
            var tooLarge = false
            val bytes = withContext(Dispatchers.IO) {
                try {
                    readUriCapped(uri, IMPORT_MAX_BYTES)
                } catch (_: StudyImageTooLarge) {
                    tooLarge = true
                    null
                } catch (_: OutOfMemoryError) {
                    tooLarge = true
                    null
                } catch (_: Exception) {
                    null
                }
            }
            when {
                bytes != null -> onBytes(bytes)
                tooLarge -> message.value = "Die Datei ist zu gross (höchstens ${IMPORT_MAX_BYTES / (1024 * 1024)} MB)."
                else -> reportFileFailure()
            }
        }
    }

    /** The bytes behind a picked document, or null (with a notice) when the provider refuses, vanished or ran dry. */
    fun reportFileFailure() {
        message.value = "Die Datei konnte nicht gelesen oder geschrieben werden."
    }

    /** [granted]: false when the provider gave no lasting permission (the folder works until the app restarts). */
    fun useTree(uri: Uri, granted: Boolean = true) {
        val app = getApplication<Application>()
        switchVaultTo("Ausgewählter Ordner") {
            val previous = graph.savedTree()
            graph.useSaf(SafVault(app, uri), uri.toString()) // the id derives from the address in AppGraph, as at every start
            graph.rememberTree(uri.toString())
            if (previous != null && previous != uri.toString()) graph.releaseTree(previous)
        }
        if (!granted) message.value = "Der Ordner gibt keine dauerhafte Berechtigung. Nach einem Neustart musst du ihn neu wählen."
    }

    fun usePrivateVault() {
        switchVaultTo("Auf diesem Tablet") {
            val previous = graph.savedTree()
            graph.useDirectory(graph.defaultRoot)
            graph.rememberTree(null)
            if (previous != null) graph.releaseTree(previous)
        }
    }

    /**
     * Changes the vault only after the open and the split note were written to the vault they came from, and while no
     * save can run: a pending autosave would otherwise write the old note into the new folder (B-18). The sync cycle
     * that is running finishes on the old vault (its host is bound to it). The saves of the task list and the calendar come
     * first too: the folder never changes while one runs or waits for its turn.
     */
    private fun switchVaultTo(label: String, swap: () -> Unit) {
        viewModelScope.launch {
            var swapped = false
            val shown = listOf(homeworkCopy, calendarCopy).filter { it.epoch > 0 }
            var splitKept: OpenNote? = null
            // The folder stays: work given up to its recovery copy is unsaved again.
            fun stay() {
                stayWithKept()
                if (splitKept != null && splitNote === splitKept) scheduleSplitSave()
            }
            for (attempt in 0 until 3) {
                try {
                    // A note that cannot be saved any more (its PDF is gone) holds nobody in the folder: its work is in a copy.
                    saveToLeave()
                    val unsavedSplit = splitNote.takeIf { splitUnsaved.value }
                    if (!leaveSplit()) return@launch stay()
                    if (unsavedSplit != null && message.value == workKept(unsavedSplit.title)) splitKept = splitNote
                } catch (error: kotlinx.coroutines.CancellationException) {
                    throw error
                } catch (error: Exception) {
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(
                        error,
                        "Der Vault wurde nicht gewechselt: die letzten Änderungen konnten nicht gespeichert werden.",
                    )
                    return@launch stay()
                }
                // An edit of a list that is only on the screen is tried again first.
                for (copy in listOf(homeworkCopy, calendarCopy)) if (copy.onlyOnScreen()) viewModelScope.launch { managedNoteMutex.withLock { saveWaiting(copy) } }
                // Waits for the locks only: once it has them, the change itself does not pause. Whatever hangs keeps its edit
                // and its lock, and goes on when the folder answers.
                val done = kotlinx.coroutines.withTimeoutOrNull(SWITCH_WAIT_MS) {
                    managedNoteMutex.withLock {
                        saveMutex.withLock {
                            splitSaveMutex.withLock {
                                // An edit made while the note was written: write it first, then try again.
                                if (dirty || splitUnsaved.value || queuedListSaves > 0 || sheetWrites > 0 || pendingBoxText.isNotEmpty()) return@withLock false
                                // An edit that no storage takes would be gone with the screen.
                                if (homeworkCopy.onlyOnScreen() || calendarCopy.onlyOnScreen()) return@withLock null
                                saveJob?.cancel()
                                splitSaveJob?.cancel()
                                turnPage()
                                turnSplit()
                                // A note of this folder that is still being read must not come up in the other one: saves would go there.
                                openGeneration += 1
                                splitGeneration += 1
                                swap()
                                adoptingFolder = true
                                keptAway = null
                                forgetLists()
                                open.value = null
                                unloaded.value = null
                                splitNote = null
                                splitPath.value = null
                                graph.busy.clear(EDITOR_BUSY_OWNER)
                                graph.busy.clear(SPLIT_BUSY_OWNER)
                                true
                            }
                        }
                    }
                }
                if (done == null) {
                    message.value = "Der Vault wurde nicht gewechselt: die letzten Änderungen konnten nicht gespeichert werden."
                    return@launch stay()
                }
                swapped = done
                if (swapped) break
            }
            if (!swapped) {
                message.value = "Der Vault wurde nicht gewechselt: die Notiz wird gerade bearbeitet."
                return@launch stay()
            }
            _vaultLabel.value = label
            vaultUnreachableNotice = null
            graph.engine.switchVault()
            if (homeworkCopy in shown) loadHomework()
            if (calendarCopy in shown) loadCalendar()
            // Edits of this folder's lists that could not be saved when it was open last.
            for (copy in listOf(homeworkCopy, calendarCopy)) viewModelScope.launch { managedNoteMutex.withLock { saveWaiting(copy) } }
            try {
                loadTree()
            } finally {
                adoptingFolder = false
            }
            adoptWorkspace()
            refreshTagIndex()
            storeWaitingPhotos()
        }
    }

    val syncAccountBusy = MutableStateFlow(false)

    /** The last sign-in or registration failure, shown inside the sign-in form; the toast is hidden behind Settings (B-11). */
    val syncAccountError = MutableStateFlow<String?>(null)

    /** What was typed into the sign-in form survives closing Settings. Cleared after a successful sign-in. */
    val syncDraftEmail = MutableStateFlow("")
    val syncDraftPassword = MutableStateFlow("")

    fun login(email: String, password: String, register: Boolean) {
        if (syncAccountBusy.value) return
        syncAccountBusy.value = true
        syncAccountError.value = null
        viewModelScope.launch {
            try {
                if (register) graph.engine.register(email, password) else graph.engine.login(email, password)
                message.value = if (register) ch.fasrv.fanotes.sync.SYNC_ACCOUNT_REGISTERED else ch.fasrv.fanotes.sync.SYNC_ACCOUNT_SIGNED_IN
                syncDraftPassword.value = ""
            } catch (error: Exception) {
                val text = ch.fasrv.fanotes.desk.userVisibleFailure(error, ch.fasrv.fanotes.sync.SYNC_ACCOUNT_FAILED)
                syncAccountError.value = text
                message.value = text
            } finally {
                syncAccountBusy.value = false
            }
        }
    }

    fun logout() {
        viewModelScope.launch { graph.engine.logout() }
    }

    fun syncNow() {
        viewModelScope.launch { graph.engine.syncNow() }
    }

    /** The notes on this tablet were synced with another account; the user takes them over into the one signed in now. */
    fun adoptForeignVault() {
        viewModelScope.launch { runCatching { graph.engine.adoptForeignVault() } }
    }

    val syncDeviceNote = MutableStateFlow<String?>(null)

    fun refreshSyncDevices() {
        viewModelScope.launch {
            runCatching { graph.engine.refreshAccount() }
                .onSuccess { syncDeviceNote.value = null }
                .onFailure { syncDeviceNote.value = "Die Geräteliste konnte nicht geladen werden." }
        }
    }

    fun clearSyncConflicts() {
        graph.engine.clearConflicts()
    }

    fun changeSyncPassword(current: String, next: String, repeat: String) {
        val problem = ch.fasrv.fanotes.sync.syncPasswordChangeError(next, repeat)
        if (problem != null) {
            message.value = problem
            return
        }
        viewModelScope.launch {
            runCatching { graph.engine.changePassword(current, next) }
                .onSuccess { message.value = "Passwort geändert. Alle anderen Geräte müssen sich neu anmelden." }
                .onFailure { error -> message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Passwort konnte nicht geändert werden.") }
        }
    }

    fun deleteSyncAccount(password: String) {
        viewModelScope.launch {
            runCatching { graph.engine.deleteAccount(password) }
                .onSuccess { message.value = "Konto und Serverdaten wurden gelöscht." }
                .onFailure { error -> message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Konto konnte nicht gelöscht werden.") }
        }
    }

    fun removeSyncDevice(deviceId: String, name: String) {
        viewModelScope.launch {
            runCatching { graph.engine.removeDevice(deviceId) }
                .onSuccess { message.value = "„$name“ wurde abgemeldet." }
                .onFailure { error -> message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Gerät konnte nicht abgemeldet werden.") }
        }
    }

    fun undo() {
        if (recognition.undoConversion()) return
        val sheets = sheetImageHistory()
        if (sheets.canUndo(session.undoStamp)) {
            sheets.undo(session.changeCount)?.let { step -> updateWorksheetPlacement(step.worksheetId, record = false) { step.before } }
            return
        }
        val marks = pdfMarkHistory()
        if (marks.canUndo(session.undoStamp)) {
            marks.undo(readPdfMarks(markdown.value), session.changeCount)?.let { updateMarkdown(writePdfMarks(markdown.value, it)) }
            return
        }
        val stamp = session.undoStamp
        val bare = try { noteInsert.beforeUndo(stamp, markdown.value, open.value?.payload ?: return, session.document) } catch (problem: ch.fasrv.fanotes.desk.NoteInsertProblem) {
            message.value = problem.message
            return
        }
        if (session.undo()) {
            if (bare != null) {
                noteInsert.history.undone()
                showNoteParts(bare.first, bare.second)
                return
            }
            // An undone section edit (insert, fold, unfold) puts the text boxes it moved back as well.
            sectionBoxHistory().undo(stamp, session, noteTextFields.value)?.let(::restoreTextBoxPlaces)
            sectionPictureHistory().undo(stamp, session, placedSheets())?.let(::restoreSheetPlacements)
            noteChanged()
        }
    }

    fun redo() {
        if (recognition.redoConversion()) return
        val sheets = sheetImageHistory()
        if (sheets.canRedo(session.undoStamp, session.changeCount)) {
            sheets.redo()?.let { step -> updateWorksheetPlacement(step.worksheetId, record = false) { step.after } }
            return
        }
        val marks = pdfMarkHistory()
        if (marks.canRedo(session.undoStamp, session.changeCount)) {
            marks.redo(readPdfMarks(markdown.value))?.let { updateMarkdown(writePdfMarks(markdown.value, it)) }
            return
        }
        val beforeRedo = session.document
        if (session.redo()) {
            val joined = try { noteInsert.afterRedo(session.undoStamp, markdown.value, open.value?.payload ?: return, beforeRedo, session.document) } catch (problem: ch.fasrv.fanotes.desk.NoteInsertProblem) {
                session.undo()
                message.value = problem.message
                return
            }
            if (joined != null) {
                noteInsert.history.redone()
                showNoteParts(joined.first, joined.second)
                return
            }
            sectionBoxHistory().redo(session.undoStamp, session, noteTextFields.value)?.let(::restoreTextBoxPlaces)
            sectionPictureHistory().redo(session.undoStamp, session, placedSheets())?.let(::restoreSheetPlacements)
            noteChanged()
        }
    }

    /** "Insert a note into this note" (NoteInsertFlow.kt); its undo is the ink step the insertion made. */
    val noteInsert: NoteInsertFlow = NoteInsertFlow(object : NoteInsertHost {
        override val scope get() = viewModelScope
        override val graph get() = this@FaNotesViewModel.graph
        override val insertTarget: InsertTarget? get() = open.value?.let { note ->
            InsertTarget(note.path, note.kind, note.inkPending || note.inkTooLarge, Triple(note.path, session.generation, editRevision)) {
                insertNoteOf(markdown.value, session.document, note.payload)
            }
        }
        override fun takeBackRubbing() = beforePageChange()
        override suspend fun saveForInsert(): Boolean {
            runCatching { saveNow() }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }
            return !dirty
        }
        override fun showInserted(stamp: InsertTarget, result: ch.fasrv.fanotes.desk.InsertedNote): Boolean {
            beforePageChange()
            if (insertTarget?.revision != stamp.revision) return false
            session.updateDocument(result.document)
            noteInsert.history.let { history ->
                val key = "${stamp.path}#${session.generation}"
                if (history.key != key) history.reset(key)
                history.record(session.undoStamp, result.placed)
            }
            showNoteParts(result.markdown, result.payload)
            graph.engine.notifyLocalChange()
            return true
        }
        override suspend fun readPicked(uri: Uri): ByteArray? {
            var tooLarge = false
            val bytes = withContext(Dispatchers.IO) {
                try { readUriCapped(uri, ch.fasrv.fanotes.vault.INSERT_MAX_SOURCE_BYTES.toInt()) } catch (_: StudyImageTooLarge) { tooLarge = true; null } catch (_: Exception) { null }
            }
            if (tooLarge) throw ch.fasrv.fanotes.desk.NoteInsertProblem("source-too-big")
            if (bytes == null) throw ch.fasrv.fanotes.desk.NoteInsertProblem("unreadable")
            return bytes
        }
        override fun say(text: String) { message.value = text }
    })

    /** The open note with another text and payload beside the ink the session already shows; saved like any edit. */
    private fun showNoteParts(text: String, payload: ch.fasrv.fanotes.json.JsonValue.Obj) {
        val note = open.value ?: return
        val next = note.copy(markdown = text, payload = payload, worksheets = ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown(text))
        // Text and ink change together: the save that writes both is completed at the next start if the app is killed in it.
        graph.pendingInserts.expect(note.path)
        markdown.value = text
        open.value = next
        // In this turn, not with the overlays read below: an edit of a box right now must already know the new ones.
        noteTextFields.value = ch.fasrv.fanotes.desk.parseNoteTextFields(payload.array("textFields"))
        noteLinks.value = ch.fasrv.fanotes.desk.parseNoteLinkMarks(payload)
        // The study marks too. Their undo steps hold lists of the other sheet: one would take the inserted marks out, or
        // shift the note's own.
        studyAnnotations.value = ch.fasrv.fanotes.study.readStudyAnnotations(payload)
        studyHistory.value = ch.fasrv.fanotes.study.AnnotationHistory()
        rememberTags(note.path, text)
        refreshOverlays()
        noteChanged()
        if (next.worksheets != note.worksheets) viewModelScope.launch { if (open.value?.path == next.path) loadBackdrop(next) }
    }

    /** Undo in the split pane: its ink, and the places of the text boxes a section edit there moved. */
    fun undoSplit() {
        if (!splitSession.canUndo) return
        val stamp = splitSession.undoStamp
        if (!splitSession.undo()) return
        splitSectionBoxHistory().undo(stamp, splitSession, splitTextFields())?.let(::restoreSplitTextBoxPlaces)
        splitSectionPictureHistory().undo(stamp, splitSession, splitSheets)?.let(::restoreSplitSheetPlacements)
        splitCanvasToken.value += 1
        splitChanged()
    }

    fun redoSplit() {
        if (!splitSession.canRedo || !splitSession.redo()) return
        splitSectionBoxHistory().redo(splitSession.undoStamp, splitSession, splitTextFields())?.let(::restoreSplitTextBoxPlaces)
        splitSectionPictureHistory().redo(splitSession.undoStamp, splitSession, splitSheets)?.let(::restoreSplitSheetPlacements)
        splitCanvasToken.value += 1
        splitChanged()
    }

    private val sectionBoxes = ch.fasrv.fanotes.desk.SectionTextBoxHistory()
    private val splitSectionBoxes = ch.fasrv.fanotes.desk.SectionTextBoxHistory()
    private val sectionPictures = ch.fasrv.fanotes.desk.SectionPictureHistory()
    private val splitSectionPictures = ch.fasrv.fanotes.desk.SectionPictureHistory()

    private fun splitSectionPictureHistory(): ch.fasrv.fanotes.desk.SectionPictureHistory {
        val key = splitNote?.let { "${it.path}#${splitSession.generation}" }
        if (splitSectionPictures.key != key) splitSectionPictures.reset(key)
        return splitSectionPictures
    }

    private fun restoreSplitSheetPlacements(places: Map<String, ch.fasrv.fanotes.desk.SheetImagePlacement>) {
        val changes = places.filter { (id, place) -> splitSheets.any { it.id == id && it.placement != place } }
        if (changes.isEmpty()) return
        splitSheets = splitSheets.map { sheet -> changes[sheet.id]?.let { sheet.copy(placement = it) } ?: sheet }
        writeSheetPlacements(changes, splitSheets.associate { it.id to it.aspect })
    }

    /** Section edits of the open note that moved placed pictures, tied to their ink undo steps. */
    private fun sectionPictureHistory(): ch.fasrv.fanotes.desk.SectionPictureHistory {
        val key = open.value?.let { "${it.path}#${session.generation}" }
        if (sectionPictures.key != key) sectionPictures.reset(key)
        return sectionPictures
    }

    /**
     * Puts the pictures at the places of an undone or redone section edit, as the text boxes are. The drag history
     * moves along (undoing a drag after this goes back relative to the ink, as after the fold itself).
     */
    private fun restoreSheetPlacements(places: Map<String, ch.fasrv.fanotes.desk.SheetImagePlacement>) {
        val note = open.value ?: return
        if (note.kind == NoteKind.PDF) return
        val history = sheetImageHistory()
        val sheets = placedSheets().filter { it.id in note.worksheets }
        val changes = places.filter { (id, place) -> sheets.any { it.id == id && it.placement != place } }
        if (changes.isEmpty()) return
        for ((id, place) in changes) history.shift(id, place.y - sheets.first { it.id == id }.placement.y)
        // On show at once: another undo right after reads the places from there.
        backdrop.value = backdrop.value.map { slice -> changes[slice.worksheetId]?.let { slice.copy(placement = it) } ?: slice }
        writeSheetPlacements(changes, sheets.associate { it.id to it.aspect })
    }

    /** Section edits of the open note that moved text boxes, tied to their ink undo steps (one history per loaded note). */
    private fun sectionBoxHistory(): ch.fasrv.fanotes.desk.SectionTextBoxHistory {
        val key = open.value?.let { "${it.path}#${session.generation}" }
        if (sectionBoxes.key != key) sectionBoxes.reset(key)
        return sectionBoxes
    }

    private fun splitSectionBoxHistory(): ch.fasrv.fanotes.desk.SectionTextBoxHistory {
        val key = splitNote?.let { "${it.path}#${splitSession.generation}" }
        if (splitSectionBoxes.key != key) splitSectionBoxes.reset(key)
        return splitSectionBoxes
    }

    /** Puts the open note's boxes at the places of an undo or redo; only y and its basis change, the text stays. */
    private fun restoreTextBoxPlaces(places: Map<String, ch.fasrv.fanotes.desk.SectionTextBoxHistory.Place>) {
        val source = open.value ?: return
        if (source.kind == NoteKind.PDF) return
        val next = ch.fasrv.fanotes.desk.noteTextFieldsWithPlaces(noteTextFields.value, places)
        if (next === noteTextFields.value) return
        open.value = source.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(source.payload, next))
        noteTextFields.value = next
    }

    private fun splitTextFields() = ch.fasrv.fanotes.desk.parseNoteTextFields(splitNote?.payload?.array("textFields"))

    private fun restoreSplitTextBoxPlaces(places: Map<String, ch.fasrv.fanotes.desk.SectionTextBoxHistory.Place>) {
        val note = splitNote ?: return
        val fields = ch.fasrv.fanotes.desk.parseNoteTextFields(note.payload.array("textFields"))
        val next = ch.fasrv.fanotes.desk.noteTextFieldsWithPlaces(fields, places)
        if (next === fields) return
        splitNote = note.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(note.payload, next))
    }

    /** Ink undo plus the PDF text marks ([ch.fasrv.fanotes.desk.PdfMarkHistory]). */
    val canUndo: Boolean get() = session.canUndo || sheetImageHistory().canUndo(session.undoStamp) || pdfMarkHistory().canUndo(session.undoStamp) || recognition.canUndoConversion
    val canRedo: Boolean get() = session.canRedo || sheetImageHistory().canRedo(session.undoStamp, session.changeCount) || pdfMarkHistory().canRedo(session.undoStamp, session.changeCount) || recognition.canRedoConversion

    private val markHistory = ch.fasrv.fanotes.desk.PdfMarkHistory()
    private val sheetHistory = ch.fasrv.fanotes.desk.SheetImageHistory()

    /** The mark history of the open note; it starts empty for another note or a replaced ink history. */
    private fun pdfMarkHistory(): ch.fasrv.fanotes.desk.PdfMarkHistory {
        val note = open.value
        val key = if (note?.kind == NoteKind.PDF) "${note.path}#${session.generation}" else null
        if (markHistory.key != key) markHistory.reset(key)
        return markHistory
    }

    fun deleteSelection() {
        session.deleteSelection(isoNow())
        noteChanged()
    }

    fun duplicateSelection() {
        session.duplicateSelection(isoNow())
        noteChanged()
    }

    /**
     * Set by the page on show and by the split: takes back ink a finger is erasing or dragging ([InkSurfaceView.takeBackRubbing]). Called
     * before the program changes that page, because a palm's lines can only go back to the page they were taken from.
     */
    var beforePageChange: () -> Unit = {}
    var beforeSplitChange: () -> Unit = {}

    fun clearInk() {
        beforePageChange()
        session.clearInk(isoNow())
        noteChanged()
    }

    fun setPlacingSection(active: Boolean) {
        if (placingSection.value != active) placingSection.value = active
    }

    fun insertSection(y: Double): String {
        beforePageChange()
        val before = session.document
        val edit = ch.fasrv.fanotes.ink.insertSectionWithPictures(before, y, sectionPictureSpans(), textBoxes = sectionTextBoxSpans(before))
        val next = edit.document
        val notice = ch.fasrv.fanotes.ink.sectionInsertNotice(before, next)
        if (notice == ch.fasrv.fanotes.ink.SECTION_PLACE_DONE) {
            session.updateDocument(next)
            applySectionPictures(edit)
            applySectionTextBoxes(edit)
            noteChanged()
        }
        placingSection.value = false
        return notice
    }

    fun toggleInkSection(id: String) {
        val index = ch.fasrv.fanotes.ink.topLevelSectionIndex(session.document, id)
        toggleSectionOf(session, id)
        val collapsed = ch.fasrv.fanotes.ink.sectionsOf(session.document).find { it.id == id }?.collapsed == true
        val line = if (index >= 0) ch.fasrv.fanotes.desk.headingLineForSection(markdown.value, index) else null
        if (line != null) {
            foldedHeadings.value = if (collapsed) foldedHeadings.value + line else foldedHeadings.value - line
        }
        noteChanged()
    }

    /** Fold gutter: hide or show the body under this source heading, and the matching ink section. */
    fun toggleHeadingFold(line: Int) {
        if (ch.fasrv.fanotes.desk.headingFoldRange(markdown.value, line) == null && line !in foldedHeadings.value) return
        val collapse = line !in foldedHeadings.value
        foldedHeadings.value = if (collapse) foldedHeadings.value + line else foldedHeadings.value - line
        syncHeadingSection(session, markdown.value, line, collapse)
        noteChanged()
    }

    fun toggleHeadingAtVisibleLine(visibleLine: Int) {
        val line = ch.fasrv.fanotes.desk.headingLineForFoldMarker(markdown.value, foldedHeadings.value, visibleLine) ?: return
        toggleHeadingFold(line)
    }

    /** Ctrl-Shift-[, Ctrl-Shift-], Ctrl-Alt-[, and Ctrl-Alt-] from the desktop fold keymap. */
    fun foldEditorCommand(command: String, visibleOffset: Int) {
        val next = ch.fasrv.fanotes.desk.headingFoldCommand(markdown.value, foldedHeadings.value, command, visibleOffset) ?: return
        replaceHeadingFolds(next)
    }

    private fun replaceHeadingFolds(next: Set<Int>) {
        val previous = foldedHeadings.value
        if (next == previous) return
        foldedHeadings.value = next
        for (line in next - previous) syncHeadingSection(session, markdown.value, line, true)
        for (line in previous - next) syncHeadingSection(session, markdown.value, line, false)
        noteChanged()
    }

    /** Opens a folded heading so a jump into its body can land on the line. */
    fun unfoldHeading(line: Int) {
        if (line !in foldedHeadings.value) return
        foldedHeadings.value = foldedHeadings.value - line
        val index = ch.fasrv.fanotes.desk.sectionIndexForHeading(markdown.value, line)
        if (index < 0) return
        val section = ch.fasrv.fanotes.ink.topLevelSections(session.document).getOrNull(index) ?: return
        if (!section.collapsed) return
        toggleSectionOf(session, section.id)
        noteChanged()
    }

    /**
     * Folds or unfolds one ink section. The placed pictures go along: they move like ink, a fold takes the ones in its
     * body away (`hidden.pictures`, as on the desktop) and an unfold brings them back. The split pane's note does the
     * same with its own worksheet records (it shows no pictures, but they must stay with its ink).
     */
    private fun toggleSectionOf(target: ch.fasrv.fanotes.ink.InkSession, id: String) {
        val onOpenNote = target === session
        if (onOpenNote) beforePageChange() else beforeSplitChange()
        val onSplitNote = !onOpenNote && target === splitSession && splitNote?.let { it.path != open.value?.path && it.kind != NoteKind.PDF } == true
        val sheets = when {
            onOpenNote -> placedSheets()
            onSplitNote -> splitSheets
            else -> emptyList()
        }
        val boxes = when {
            onOpenNote -> sectionTextBoxSpans(target.document)
            onSplitNote -> splitNote?.let { textBoxSpansOf(ch.fasrv.fanotes.desk.parseNoteTextFields(it.payload.array("textFields")), target.document) }.orEmpty()
            else -> emptyList()
        }
        val edit = ch.fasrv.fanotes.ink.toggleSectionWithPictures(target.document, id, ch.fasrv.fanotes.desk.sectionPictureSpans(sheets), textBoxes = boxes)
        target.updateDocument(edit.document)
        if (target === splitSession) splitCanvasToken.value += 1
        if (onOpenNote) {
            applySectionPictures(edit)
            applySectionTextBoxes(edit)
        }
        if (onSplitNote) {
            applySplitSectionPictures(edit)
            applySplitSectionTextBoxes(edit)
        }
    }

    /** Placed pictures of the open handwriting note on show, with their aspect. */
    private fun placedSheets(): List<ch.fasrv.fanotes.desk.PlacedSheet> {
        if (open.value?.kind == NoteKind.PDF) return emptyList()
        return backdrop.value.mapNotNull { slice ->
            val placement = slice.placement?.takeIf { slice.worksheetId.isNotEmpty() } ?: return@mapNotNull null
            ch.fasrv.fanotes.desk.PlacedSheet(slice.worksheetId, placement, sliceAspect(slice))
        }.distinctBy { it.id }
    }

    private fun sectionPictureSpans(): List<ch.fasrv.fanotes.ink.SheetPictureSpan> =
        ch.fasrv.fanotes.desk.sectionPictureSpans(placedSheets())

    /**
     * Text boxes of the open handwriting note as a section edit takes them (top and bottom edge in paper widths). The
     * height is the box laid out as InkSurfaceView draws it, wrapped at its width.
     */
    private fun sectionTextBoxSpans(document: ch.fasrv.fanotes.ink.InkDocument): List<ch.fasrv.fanotes.ink.SheetTextBoxSpan> {
        if (open.value?.kind == NoteKind.PDF) return emptyList()
        return textBoxSpansOf(noteTextFields.value, document)
    }

    private val sectionBoxPainter = NoteTextBoxPainter()

    private fun textBoxSpansOf(fields: List<ch.fasrv.fanotes.desk.NoteTextField>, document: ch.fasrv.fanotes.ink.InkDocument): List<ch.fasrv.fanotes.ink.SheetTextBoxSpan> {
        if (fields.isEmpty()) return emptyList()
        return ch.fasrv.fanotes.desk.sectionTextBoxSpans(fields, document.sourceWidth, document.sourceHeight) { field ->
            noteTextBoxHeightPx(sectionBoxPainter, field, document.sourceWidth)
        }
    }

    /** The split pane's note: the places a fold there gave its text boxes go into its payload (the pane shows no boxes). */
    private fun applySplitSectionTextBoxes(edit: ch.fasrv.fanotes.ink.SectionPicturesEdit) {
        val note = splitNote ?: return
        if (note.kind == NoteKind.PDF) return
        val fields = splitTextFields()
        splitSectionBoxHistory().record(splitSession, fields, edit)
        val moved = ch.fasrv.fanotes.desk.noteTextFieldsAfterSectionMoves(fields, edit.textBoxMoves, edit.document.sourceWidth, edit.document.sourceHeight)
        if (moved === fields) return
        splitNote = note.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(note.payload, moved))
    }

    /**
     * Stores the places a section edit gave the text boxes: only `y` (and its basis) changes, never the text. A box a
     * fold holds keeps its last place in the note and is hidden by InkSurfaceView until its section opens again.
     */
    private fun applySectionTextBoxes(edit: ch.fasrv.fanotes.ink.SectionPicturesEdit) {
        val source = open.value ?: return
        if (source.kind == NoteKind.PDF) return
        // A box being typed in that the fold takes away: its editor closes (NotePageView stores the text first).
        if (noteTextFieldFocus.value?.let { it in edit.hiddenTextBoxes } == true) noteTextFieldFocus.value = null
        val before = noteTextFields.value
        sectionBoxHistory().record(session, before, edit)
        val moved = ch.fasrv.fanotes.desk.noteTextFieldsAfterSectionMoves(
            before,
            edit.textBoxMoves,
            edit.document.sourceWidth,
            edit.document.sourceHeight,
        )
        if (moved === before) return
        open.value = source.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(source.payload, moved))
        noteTextFields.value = moved
    }

    private fun sliceAspect(slice: BackdropSlice): Double? =
        slice.storedAspect ?: slice.bitmap?.takeIf { !it.isRecycled && it.width > 0 }?.let { it.height.toDouble() / it.width }

    /**
     * Stores the places a section edit gave the pictures. The backdrop is patched at once, so a second edit right
     * after sees them; the worksheet records follow off the main thread. Undo steps of a moved picture move along;
     * those of a picture a fold now holds are dropped, so an undo cannot write a stale place for it.
     */
    private fun applySectionPictures(edit: ch.fasrv.fanotes.ink.SectionPicturesEdit) {
        val note = open.value ?: return
        if (note.kind == NoteKind.PDF) return
        val history = sheetImageHistory()
        edit.hidden.forEach { history.purge(it) }
        val current = backdrop.value
        val sheets = placedSheets().filter { it.id in note.worksheets }
        sectionPictureHistory().record(session, sheets, edit)
        val changes = ch.fasrv.fanotes.desk.sectionPictureChanges(sheets, edit.moves)
        if (changes.isEmpty()) return
        for ((id, next) in changes) sheets.first { it.id == id }.let { history.shift(id, next.y - it.placement.y) }
        backdrop.value = current.map { slice -> changes[slice.worksheetId]?.let { slice.copy(placement = it) } ?: slice }
        writeSheetPlacements(changes, sheets.associate { it.id to it.aspect })
    }

    /** Writes of worksheet records that run or wait for [worksheetBoxMutex]. Main thread only. */
    private var sheetWrites = 0

    /**
     * Runs [work] on the worksheet records of the folder open now, after those asked for before (the lock is first come,
     * first served). Never cancelled: the edit may already be on screen. [worksheetBoxMutex] cannot be taken twice, so
     * nothing that holds it may call this.
     */
    private suspend fun <T> writingSheets(work: (VaultIo) -> T): T {
        val home = graph.boundVault()
        sheetWrites += 1
        return withContext(kotlinx.coroutines.NonCancellable) {
            worksheetBoxMutex.withLock {
                // Only from here on: the lock is handed over on the main thread, which stands still while it waits for the disk.
                val ticket = diskWrites.begin()
                try {
                    withContext(Dispatchers.IO) { try { work(home.io) } finally { ticket.end() } }
                } finally {
                    ticket.end()
                    sheetWrites -= 1
                    graph.engine.notifyLocalChange()
                }
            }
        }
    }

    /** Whoever leaves or reads a note waits for its worksheet records first. A storage that does not answer is said, again and again. */
    private suspend fun sheetsWritten() {
        if (sheetWrites == 0) return
        val notice = viewModelScope.launch {
            kotlinx.coroutines.delay(SHEET_WAIT_MS)
            while (true) {
                message.value = SHEET_WAITS_NOTICE
                kotlinx.coroutines.delay(SHEET_WAIT_AGAIN_MS)
            }
        }
        try {
            while (sheetWrites > 0) worksheetBoxMutex.withLock { }
        } finally {
            notice.cancel()
            if (message.value == SHEET_WAITS_NOTICE) message.value = null
        }
    }

    private fun sheetNotWritten(error: Exception) {
        message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Der Platz eines Bildes konnte nicht gespeichert werden.")
    }

    private fun writeSheetPlacements(changes: Map<String, ch.fasrv.fanotes.desk.SheetImagePlacement>, aspects: Map<String, Double?>) {
        viewModelScope.launch {
            val failed = writingSheets { io ->
                // One record that cannot be written keeps none of the others back.
                changes.mapNotNull { (id, next) ->
                    try {
                        val path = ".fanotes/worksheets/$id.json"
                        val root = io.read(path)?.decodeToString()?.let { parseJson(it) } as? JsonValue.Obj ?: return@mapNotNull null
                        ch.fasrv.fanotes.desk.writeSheetPlacement(root, next, ch.fasrv.fanotes.desk.readSheetAspect(root) ?: aspects[id])
                        root.put("updatedAt", ch.fasrv.fanotes.json.jsonString(isoNow()))
                        io.write(path, root.stringify().encodeToByteArray())
                        null
                    } catch (error: Exception) {
                        error
                    }
                }
            }
            failed.firstOrNull()?.let(::sheetNotWritten)
        }
    }

    /** Placed pictures of the split pane's note (read when it loads); the pane draws none, but its ink moves them. */
    private var splitSheets: List<ch.fasrv.fanotes.desk.PlacedSheet> = emptyList()
    private var splitSheetsJob: Job? = null

    private fun loadSplitSheets(note: OpenNote?) {
        splitSheetsJob?.cancel()
        splitSheets = emptyList()
        if (note == null || note.kind == NoteKind.PDF || note.worksheets.isEmpty()) return
        val path = note.path
        splitSheetsJob = viewModelScope.launch {
            sheetsWritten()
            val read = withContext(Dispatchers.IO) {
                note.worksheets.mapNotNull { id ->
                    val json = graph.vault.read(".fanotes/worksheets/$id.json")?.decodeToString()?.let { parseJson(it) } as? JsonValue.Obj ?: return@mapNotNull null
                    val placement = ch.fasrv.fanotes.desk.readSheetPlacement(json) ?: return@mapNotNull null
                    val aspect = ch.fasrv.fanotes.desk.readSheetAspect(json) ?: json.string("sourceRelativePath")?.let { source ->
                        val bytes = graph.vault.read(source) ?: return@let null
                        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
                        android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                        if (bounds.outWidth > 0) bounds.outHeight.toDouble() / bounds.outWidth else null
                    }
                    ch.fasrv.fanotes.desk.PlacedSheet(id, placement, aspect)
                }
            }
            if (splitPath.value == path || splitNote?.path == path) splitSheets = read
        }
    }

    private fun applySplitSectionPictures(edit: ch.fasrv.fanotes.ink.SectionPicturesEdit) {
        splitSectionPictureHistory().record(splitSession, splitSheets, edit)
        val changes = ch.fasrv.fanotes.desk.sectionPictureChanges(splitSheets, edit.moves)
        if (changes.isEmpty()) return
        splitSheets = splitSheets.map { sheet -> changes[sheet.id]?.let { sheet.copy(placement = it) } ?: sheet }
        writeSheetPlacements(changes, splitSheets.associate { it.id to it.aspect })
    }

    val noteLinks = MutableStateFlow<List<ch.fasrv.fanotes.desk.NoteLinkMark>>(emptyList())
    val noteTextFields = MutableStateFlow<List<ch.fasrv.fanotes.desk.NoteTextField>>(emptyList())
    val noteTextFieldFocus = MutableStateFlow<String?>(null)

    /** Study annotations ("Lernen" tools) of the open note, in the payload's `annotations` array. */
    val studyAnnotations = MutableStateFlow<List<ch.fasrv.fanotes.study.StudyAnnotation>>(emptyList())
    val studyHistory = MutableStateFlow(ch.fasrv.fanotes.study.AnnotationHistory())
    private var studyHistoryPath: String? = null
    val worksheetBoxes = MutableStateFlow<List<ch.fasrv.fanotes.desk.AnchoredBox>>(emptyList())
    val worksheetHighlights = MutableStateFlow<List<ch.fasrv.fanotes.desk.AnchoredHighlight>>(emptyList())
    val bookPane = MutableStateFlow<BookPaneState?>(null)
    val bookOpen = MutableStateFlow(false)

    private var overlayRead = 0

    fun refreshOverlays() {
        val note = open.value
        // In this turn: until then the lists are those of the note shown before, and an edit would write them into this one.
        noteLinks.value = ch.fasrv.fanotes.desk.parseNoteLinkMarks(note?.payload)
        noteTextFields.value = ch.fasrv.fanotes.desk.parseNoteTextFields(note?.payload?.array("textFields"))
        loadStudyAnnotations(note)
        val read = ++overlayRead
        viewModelScope.launch {
            sheetsWritten()
            val before = worksheetBoxes.value
            val overlay = withContext(Dispatchers.IO) {
                val boxes = mutableListOf<ch.fasrv.fanotes.desk.AnchoredBox>()
                val marks = mutableListOf<ch.fasrv.fanotes.desk.AnchoredHighlight>()
                for (worksheet in note?.worksheets.orEmpty()) {
                    val path = ".fanotes/worksheets/$worksheet.json"
                    readVaultMeta(path, emptyList(), ::parseWorksheetBoxes).forEach { boxes += ch.fasrv.fanotes.desk.AnchoredBox(worksheet, it) }
                    readVaultMeta(path, emptyList(), ::parseWorksheetHighlights).forEach { marks += ch.fasrv.fanotes.desk.AnchoredHighlight(worksheet, it) }
                }
                boxes to marks
            }
            // A newer read (another note, other sheets) has the say. A rename in between changes nothing here.
            if (read != overlayRead) return@launch
            // A concurrent keystroke or a failed write still belongs on screen.
            if (before !== worksheetBoxes.value) return@launch refreshOverlays()
            worksheetBoxes.value = overlay.first.map { anchored ->
                val edit = pendingBoxText[anchored.worksheetId to anchored.box.id]
                if (edit == null) anchored else anchored.copy(box = anchored.box.copy(text = edit.box.text))
            }
            worksheetHighlights.value = overlay.second
        }
    }

    fun addWorksheetHighlight(worksheetId: String, mark: WorksheetHighlight) {
        if (open.value?.worksheets?.contains(worksheetId) != true) return
        viewModelScope.launch {
            try {
                writingSheets { io -> mutateHighlights(io, worksheetId) { it + mark } }
            } catch (error: Exception) {
                if (!ch.fasrv.fanotes.desk.isVaultWriteFailure(error)) throw error
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Markierung konnte nicht gespeichert werden.")
                return@launch
            }
            refreshOverlays()
        }
    }

    fun removeWorksheetHighlight(id: String) {
        val sheets = open.value?.worksheets.orEmpty()
        // A missing unrelated sheet must not prevent removal. A mark just added may still be waiting to appear.
        val targets = worksheetHighlights.value.filter { it.mark.id == id && it.worksheetId in sheets }
            .map { it.worksheetId }.ifEmpty { sheets }
        viewModelScope.launch {
            try {
                writingSheets { io ->
                    for (worksheet in targets) {
                        mutateHighlights(io, worksheet) { marks -> marks.filter { it.id != id } }
                    }
                }
            } catch (error: Exception) {
                if (!ch.fasrv.fanotes.desk.isVaultWriteFailure(error)) throw error
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Markierung konnte nicht entfernt werden.")
                return@launch
            }
            refreshOverlays()
        }
    }

    /**
     * Moves or resizes a placed picture by a step in paper widths, with the desktop clamp. Only the
     * `placement` and `aspect` fields change; every other field of the record stays as stored.
     */
    fun nudgeWorksheetImage(id: String, dx: Double, dy: Double, dWidth: Double) {
        updateWorksheetPlacement(id) { current ->
            ch.fasrv.fanotes.desk.SheetImagePlacement(current.x + dx, current.y + dy, current.width + dWidth)
        }
    }

    /** A finger drag ended: store [after] (the drag already clamped it) as one undo step. */
    fun placeWorksheetImage(id: String, after: ch.fasrv.fanotes.desk.SheetImagePlacement) {
        updateWorksheetPlacement(id) { after }
    }

    private fun updateWorksheetPlacement(
        id: String,
        record: Boolean = true,
        change: (ch.fasrv.fanotes.desk.SheetImagePlacement) -> ch.fasrv.fanotes.desk.SheetImagePlacement,
    ) {
        val note = open.value ?: return
        if (id !in note.worksheets) return
        val natural = backdrop.value.firstOrNull { it.worksheetId == id }?.bitmap
            ?.takeIf { !it.isRecycled && it.width > 0 }?.let { it.height.toDouble() / it.width }
        // A picture must never be recorded under the temporary step of a finger still holding ink.
        if (record) beforePageChange()
        val inkStamp = session.undoStamp
        viewModelScope.launch {
            val step = try { writingSheets { io ->
                val path = ".fanotes/worksheets/$id.json"
                val raw = io.read(path)?.decodeToString() ?: return@writingSheets null
                val root = parseJson(raw) as? JsonValue.Obj ?: return@writingSheets null
                // Read here, not when asked for: a step that waited counts from the place written before it.
                val current = ch.fasrv.fanotes.desk.readSheetPlacement(root) ?: return@writingSheets null
                val next = ch.fasrv.fanotes.desk.clampSheetPlacement(change(current))
                ch.fasrv.fanotes.desk.writeSheetPlacement(root, next, ch.fasrv.fanotes.desk.readSheetAspect(root) ?: natural)
                root.put("updatedAt", ch.fasrv.fanotes.json.jsonString(isoNow()))
                io.write(path, root.stringify().encodeToByteArray())
                ch.fasrv.fanotes.desk.SheetImageHistory.Step(id, current, next)
            } } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                sheetNotWritten(error)
                null
            }
            // A moved picture only changes its own slice: reloading the backdrop would blank (and for a PDF note
            // re-render) every page. A failed write or an unchanged placement reloads, which also drops the drag preview.
            // Another note is open now: the sheet record is written, but this note's overlays are not on screen.
            if (open.value?.path != note.path) return@launch
            val before = backdrop.value.firstOrNull { it.worksheetId == id }?.placement
            if (step != null && open.value?.path == note.path && ch.fasrv.fanotes.desk.canPatchSheetPlacement(before, step.after)) {
                backdrop.value = backdrop.value.map { if (it.worksheetId == id) it.copy(placement = step.after, storedAspect = it.storedAspect ?: natural) else it }
            } else {
                loadBackdrop(note)
            }
            if (step == null) return@launch
            if (record) sheetImageHistory().record(step, inkStamp)
            noteChanged()
        }
    }

    private fun sheetImageHistory(): ch.fasrv.fanotes.desk.SheetImageHistory {
        val note = open.value
        val key = note?.let { "${it.path}#${session.generation}" }
        if (sheetHistory.key != key) sheetHistory.reset(key)
        return sheetHistory
    }

    fun removeWorksheet(id: String) {
        val note = open.value ?: return
        if (id !in note.worksheets) return
        val label = backdrop.value.firstOrNull { it.worksheetId == id }?.label?.ifBlank { null } ?: "Arbeitsblatt"
        askConfirm(
            ch.fasrv.fanotes.desk.PendingConfirm(
                "Arbeitsblatt entfernen",
                "„$label“ wirklich aus dieser Notiz entfernen? Die PDF-/Bilddatei wird aus dem Vault gelöscht.",
                "Entfernen",
            ),
        ) {
            viewModelScope.launch {
                val current = open.value ?: return@launch
                // The confirmation may outlive a note switch: only the note it was asked for loses the sheet.
                if (current.path != note.path || id !in current.worksheets) return@launch
                val next = ch.fasrv.fanotes.famd.detachWorksheet(markdown.value, id)
                markdown.value = next
                sheetImageHistory().purge(id)
                sectionPictureHistory().purge(id)
                val updated = current.copy(markdown = next, worksheets = ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown(next))
                open.value = updated
                // Mark the note and detach before the IO suspends, so a note switch cannot separate them.
                noteChanged()
                // Confirmation discards pending typing on this sheet. A write already on disk must finish before deletion.
                pendingBoxText.keys.removeAll { it.first == id }
                val home = graph.boundVault()
                try {
                    // The reference leaves the file first. Do not hold the worksheet lock while saving the note.
                    saveNow()
                    writingSheets { home.store.deleteWorksheet(id) }
                } catch (error: Exception) {
                    if (error is kotlinx.coroutines.CancellationException) throw error
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Arbeitsblatt konnte nicht entfernt werden.")
                    return@launch
                }
                if (open.value?.path == updated.path) {
                    loadBackdrop(open.value ?: updated)
                    refreshOverlays()
                }
                message.value = "„$label“ wurde aus der Notiz entfernt."
            }
        }
    }

    private fun mutateHighlights(io: VaultIo, worksheet: String, transform: (List<WorksheetHighlight>) -> List<WorksheetHighlight>) {
        val path = ".fanotes/worksheets/$worksheet.json"
        val raw = io.read(path)?.decodeToString() ?: throw UnreadableVaultFileException(path)
        val root = parseVaultMetaOrNull(raw, ::parseJson) as? ch.fasrv.fanotes.json.JsonValue.Obj ?: throw UnreadableVaultFileException(path)
        val marks = parseWorksheetHighlights(raw)
        val next = transform(marks)
        if (next == marks) return
        root.put("highlights", ch.fasrv.fanotes.json.JsonValue.Arr(next.map { mark ->
            ch.fasrv.fanotes.json.jsonObject(
                "id" to ch.fasrv.fanotes.json.jsonString(mark.id),
                "page" to ch.fasrv.fanotes.json.jsonNumber(mark.page.toDouble()),
                "x" to ch.fasrv.fanotes.json.jsonNumber(mark.x),
                "y" to ch.fasrv.fanotes.json.jsonNumber(mark.y),
                "width" to ch.fasrv.fanotes.json.jsonNumber(mark.width),
                "height" to ch.fasrv.fanotes.json.jsonNumber(mark.height),
                "color" to ch.fasrv.fanotes.json.jsonString(mark.color),
            )
        }.toMutableList()))
        root.put("updatedAt", ch.fasrv.fanotes.json.jsonString(isoNow()))
        io.write(path, root.stringify().encodeToByteArray())
    }

    fun importSubjectBook(folder: String, name: String, bytes: ByteArray) {
        viewModelScope.launch {
            val subject = folder.trim('/')
            if (subject.isEmpty()) {
                message.value = "Das Fach wurde nicht gefunden."
                return@launch
            }
            val path = try {
                withContext(Dispatchers.IO) { graph.store.importUniquePdf(subject, name, bytes) }
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Buch konnte nicht hinzugefügt werden.")
                return@launch
            }
            val next = try {
                withContext(Dispatchers.IO) {
                    val current = readVaultMetaForWrite(SUBJECT_BOOKS_PATH, emptyList(), ::parseSubjectBooks)
                    val updated = attachSubjectBook(current, subject, path, 1)
                    graph.vault.write(SUBJECT_BOOKS_PATH, serializeSubjectBooks(updated).encodeToByteArray())
                    updated
                }
            } catch (error: java.io.IOException) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Buch konnte nicht hinzugefügt werden.")
                return@launch
            }
            books.value = next
            openCreatedFolder(subject)
            refreshTree()
            open.value?.let { refreshBook(it) }
            message.value = "Buch zum Fach hinzugefügt. Oben blendest du die Ansicht ein."
            graph.engine.notifyLocalChange()
        }
    }

    fun detachSubjectBook(folder: String) {
        viewModelScope.launch {
            val subject = folder.trim('/')
            val next = try {
                withContext(Dispatchers.IO) {
                    val current = readVaultMetaForWrite(SUBJECT_BOOKS_PATH, emptyList(), ::parseSubjectBooks)
                    val updated = detachSubjectBook(current, subject)
                    graph.vault.write(SUBJECT_BOOKS_PATH, serializeSubjectBooks(updated).encodeToByteArray())
                    updated
                }
            } catch (error: java.io.IOException) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Buch konnte nicht entfernt werden.")
                return@launch
            }
            books.value = next
            val pane = bookPane.value
            if (pane?.subjectPath == subject) {
                bookPane.value = null
                pane.bitmap?.recycle()
            }
            message.value = "Buch vom Fach entfernt. Die PDF-Datei bleibt im Ordner."
            graph.engine.notifyLocalChange()
        }
    }

    fun attachSubjectBook(folder: String, pdf: String) {
        viewModelScope.launch {
            books.value = try {
                withContext(Dispatchers.IO) {
                    val current = readVaultMetaForWrite(SUBJECT_BOOKS_PATH, emptyList(), ::parseSubjectBooks)
                    val next = attachSubjectBook(current, folder, pdf, 1)
                    graph.vault.write(SUBJECT_BOOKS_PATH, serializeSubjectBooks(next).encodeToByteArray())
                    next
                }
            } catch (error: java.io.IOException) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Buch konnte nicht hinzugefügt werden.")
                return@launch
            }
            graph.engine.notifyLocalChange()
            open.value?.let { refreshBook(it) }
        }
    }

    fun toggleBookView() {
        val note = open.value
        val hasBook = note != null && ch.fasrv.fanotes.desk.subjectBookForNote(books.value, note.path) != null
        if (!hasBook) {
            message.value = "Öffne eine Notiz in einem Fach, um ein Buch hinzuzufügen."
            return
        }
        val placement = deskSettings.value["book-placement"].orEmpty().ifBlank { "rechts" }
        val next = ch.fasrv.fanotes.desk.toggleSubjectBookView(bookOpen.value, placement)
        bookOpen.value = next.open
        if (next.open) refreshBook(note)
    }

    fun turnBook(delta: Int) {
        val current = bookPane.value ?: return
        if (current.needsPassword || current.pageCount <= 0) return
        val nextPage = (current.page + delta).coerceIn(1, current.pageCount)
        if (nextPage == current.page) return
        viewModelScope.launch {
            val next = try {
                withContext(Dispatchers.IO) {
                    val stored = readVaultMetaForWrite(SUBJECT_BOOKS_PATH, emptyList(), ::parseSubjectBooks)
                    val updated = recordSubjectBookPage(stored, current.subjectPath, nextPage)
                    graph.vault.write(SUBJECT_BOOKS_PATH, serializeSubjectBooks(updated).encodeToByteArray())
                    books.value = updated
                    updated.firstOrNull { it.subjectPath == current.subjectPath }?.let { renderBookPage(it) }
                }
            } catch (error: java.io.IOException) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Seite konnte nicht gespeichert werden.")
                return@launch
            }
            val old = bookPane.value?.bitmap
            bookPane.value = next
            bookPasswordRejected.value = next?.needsPassword == true && bookPasswords[next.bookPath].orEmpty().isNotEmpty()
            if (old != null && old !== next?.bitmap) old.recycle()
            graph.engine.notifyLocalChange()
        }
    }

    private fun refreshBook(note: OpenNote) {
        viewModelScope.launch {
            val next = withContext(Dispatchers.IO) {
                val stored = readVaultMeta(SUBJECT_BOOKS_PATH, emptyList(), ::parseSubjectBooks)
                books.value = stored
                val record = subjectBookForNote(stored, note.path) ?: return@withContext null
                renderBookPage(record)
            }
            val old = bookPane.value?.bitmap
            bookPane.value = next
            bookPasswordRejected.value = next?.needsPassword == true && bookPasswords[next.bookPath].orEmpty().isNotEmpty()
            if (old != null && old !== next?.bitmap) old.recycle()
        }
    }

    fun submitBookPassword(value: String) {
        val current = bookPane.value ?: return
        bookPasswords[current.bookPath] = value
        bookPasswordRejected.value = false
        val record = books.value.find { it.subjectPath == current.subjectPath } ?: return
        viewModelScope.launch {
            val next = withContext(Dispatchers.IO) { renderBookPage(record) }
            val old = bookPane.value?.bitmap
            bookPane.value = next
            bookPasswordRejected.value = next?.needsPassword == true && value.isNotEmpty()
            if (old != null && old !== next?.bitmap) old.recycle()
        }
    }

    private fun renderBookPage(record: SubjectBook): BookPaneState? {
        val bytes = notePdfBytes(record.bookPath) ?: return null
        val file = java.io.File.createTempFile("fanotes-book", ".pdf")
        return try {
            file.writeBytes(bytes)
            android.os.ParcelFileDescriptor.open(file, android.os.ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                try {
                openBookPdf(descriptor, record.bookPath).use { renderer ->
                    if (renderer.pageCount == 0) return null
                    val index = (record.lastPage - 1).coerceIn(0, renderer.pageCount - 1)
                    val bitmap = renderer.openPage(index).use { page ->
                        val width = 900
                        val height = (width * page.height.toFloat() / page.width.toFloat()).toInt().coerceAtLeast(1)
                        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also {
                            it.eraseColor(android.graphics.Color.WHITE)
                            try {
                                page.render(it, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            } catch (error: Throwable) {
                                it.recycle()
                                throw error
                            }
                        }
                    }
                    BookPaneState(record.bookPath, record.subjectPath, index + 1, renderer.pageCount, bitmap, record.bookPath.substringAfterLast('/'))
                }
                } catch (error: Exception) {
                    if (!ch.fasrv.fanotes.desk.pdfNeedsPassword(error.javaClass.simpleName, error.message.orEmpty())) throw error
                    BookPaneState(record.bookPath, record.subjectPath, record.lastPage.coerceAtLeast(1), 0, null, record.bookPath.substringAfterLast('/'), needsPassword = true)
                }
            }
        } finally {
            file.delete()
        }
    }

    private fun openBookPdf(descriptor: android.os.ParcelFileDescriptor, path: String): android.graphics.pdf.PdfRenderer {
        val password = bookPasswords[path].orEmpty()
        if (password.isNotEmpty() && android.os.Build.VERSION.SDK_INT >= 35) {
            val params = android.graphics.pdf.LoadParams.Builder().setPassword(password).build()
            return android.graphics.pdf.PdfRenderer(descriptor, params)
        }
        return android.graphics.pdf.PdfRenderer(descriptor)
    }

    fun placeNoteLink(page: Int, x: Double, y: Double, style: String) {
        val source = open.value ?: return
        viewModelScope.launch {
            try {
                val created = withContext(Dispatchers.IO) {
                    ch.fasrv.fanotes.desk.createLinkedNote(graph.store, source.path)
                }
                // The note was created off the main thread; the link goes to the note it was placed on.
                val current = open.value
                if (current == null || !ch.fasrv.fanotes.desk.stillOpen(current.path, source.path)) {
                    refreshTree()
                    message.value = "Die Notiz wurde gewechselt. Die Verlinkung wurde nicht gesetzt."
                    return@launch
                }
                val link = ch.fasrv.fanotes.desk.placeNewNoteLink(
                    sourcePath = source.path,
                    targetPath = created,
                    page = page,
                    x = x,
                    y = y,
                    style = style,
                )
                val links = ch.fasrv.fanotes.desk.parseNoteLinkMarks(current.payload) + link
                val payload = (current.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
                payload.put("noteLinks", ch.fasrv.fanotes.desk.noteLinksJson(links))
                open.value = current.copy(payload = payload)
                noteLinks.value = links
                noteChanged()
                refreshTree()
                message.value = "Verlinkung gesetzt."
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Verlinkung konnte nicht gesetzt werden.")
            }
        }
    }

    /** A placed link keeps the note's `.md` name on every device; the note itself may be a converted one. */
    fun openPlacedNoteLink(target: String) {
        val home = graph.vaultId
        viewModelScope.launch {
            val path = withContext(Dispatchers.IO) { runCatching { ch.fasrv.fanotes.vault.noteFileOf(graph.vault, target) }.getOrDefault(target) }
            if (graph.vaultId == home) openPath(path)
        }
    }

    fun askConfirm(request: ch.fasrv.fanotes.desk.PendingConfirm, action: () -> Unit) {
        confirmAction = action
        confirmRequest.value = request
    }

    fun acceptConfirm() {
        val action = confirmAction
        dismissConfirm()
        action?.invoke()
    }

    @Volatile var penAwakeUntilMs: Long = 0L

    /** Keeps the screen on for three minutes after the latest pen sample. */
    fun notePenActivity() {
        penAwakeUntilMs = System.currentTimeMillis() + 180_000L
    }

    fun recordPenSample(x: Double, y: Double) {
        notePenActivity()
        val now = System.currentTimeMillis()
        // Most move events fall inside the log's sampling gap; skip building an event the log would drop.
        if (!bugLog.penSampleDue(now)) return
        bugLog.recordPen(
            ch.fasrv.fanotes.desk.BugReportEvent(
                at = now,
                kind = "pen",
                noteId = ch.fasrv.fanotes.desk.bugReportNoteRef(open.value?.path),
                x = ch.fasrv.fanotes.desk.compactCoord(x),
                y = ch.fasrv.fanotes.desk.compactCoord(y),
                pointerType = "pen",
                tool = tool.value.name.lowercase(),
                version = installedVersion,
                platform = "android",
            ),
            now,
        )
    }

    fun recordBugTool(name: String) {
        recordBug("tool", open.value?.path, name)
        // Same as the desktop listener: only a slugged tool name is counted, and only while sharing is on.
        graph.diagnostics.recordFeature("tool." + name.lowercase().replace(Regex("[^a-z0-9]+"), "-").take(30))
    }

    fun openBugReport() {
        bugReportOpen.value = true
        bugReportMessage.value = null
    }

    /** Same entry point as the desktop shortcut: the panel for the owner account, else the anonymous bug report. */
    fun openWorkRequests() {
        if (workRequestsAllowed.value) workRequestsOpen.value = true else openBugReport()
    }

    fun closeWorkRequests() {
        workRequestsOpen.value = false
    }

    /** Logs and version for a new request; the same five-minute buffer as the bug report. */
    fun workRequestLogs(): List<ch.fasrv.fanotes.desk.BugReportEvent> = bugLog.snapshot(System.currentTimeMillis())

    fun closeBugReport() {
        bugReportOpen.value = false
    }

    fun sendBugReport(description: String) {
        if (bugReportBusy.value) return
        val now = System.currentTimeMillis()
        val request = ch.fasrv.fanotes.desk.buildBugReportRequest(
            description = description,
            events = bugLog.snapshot(now),
            version = installedVersion,
            platform = "android",
            now = now,
        )
        if (request.body.description.isBlank() || request.body.events.isEmpty()) {
            bugReportMessage.value = "Bitte beschreibe den Fehler kurz. Die letzten fünf Minuten müssen am Bericht hängen."
            return
        }
        bugReportBusy.value = true
        bugReportMessage.value = null
        viewModelScope.launch {
            val result = try {
                withContext(Dispatchers.IO) {
                    runCatching {
                        val call = okhttp3.Request.Builder()
                            .url(request.url)
                            .header("Accept", "application/json")
                            .header("Content-Type", "application/json")
                            .post(request.json.toByteArray().toRequestBody("application/json".toMediaType()))
                            .build()
                        ch.fasrv.fanotes.net.httpsOnlyClient().newCall(call).execute().use { response ->
                            when {
                                response.isSuccessful -> "Bericht gesendet."
                                response.code == 400 -> "Bitte beschreibe den Fehler kurz. Die letzten fünf Minuten müssen am Bericht hängen."
                                else -> "Der Bericht konnte nicht gesendet werden. Prüfe die Verbindung zu fanotes.fasrv.ch."
                            }
                        }
                    }.getOrElse { "Der Bericht konnte nicht gesendet werden. Prüfe die Verbindung zu fanotes.fasrv.ch." }
                }
            } finally {
                bugReportBusy.value = false
            }
            bugReportMessage.value = result
            message.value = result
            if (result == "Bericht gesendet.") bugReportOpen.value = false
        }
    }

    private fun recordBug(kind: String, noteId: String?, tool: String? = null) {
        val now = System.currentTimeMillis()
        bugLog.record(
            ch.fasrv.fanotes.desk.BugReportEvent(
                at = now,
                kind = kind,
                noteId = ch.fasrv.fanotes.desk.bugReportNoteRef(noteId),
                tool = tool,
                version = installedVersion,
                platform = "android",
            ),
            now,
        )
    }

    fun dismissConfirm() {
        confirmRequest.value = null
        confirmAction = null
    }

    fun rememberPaperCamera(
        path: String,
        zoom: Double,
        rotation: Double,
        centreX: Double,
        centreY: Double,
        pageWidth: Double,
        pageHeight: Double,
        anchor: ch.fasrv.fanotes.desk.PaperTextAnchor?,
    ) {
        val key = ch.fasrv.fanotes.desk.paperViewMemoryKey(path)
        if (key.isEmpty()) return
        paperViews = ch.fasrv.fanotes.desk.rememberPaperView(
            paperViews,
            key,
            zoom = zoom,
            rotation = rotation,
            centreX = centreX,
            centreY = centreY,
            pageWidth = pageWidth,
            pageHeight = pageHeight,
            anchor = anchor,
        )
        graph.writePaperViews(ch.fasrv.fanotes.desk.serializePaperViewMemory(paperViews))
    }

    fun recallPaperCamera(path: String): ch.fasrv.fanotes.desk.PaperViewMemoryEntry? =
        ch.fasrv.fanotes.desk.recallPaperView(paperViews, ch.fasrv.fanotes.desk.paperViewMemoryKey(path))

    private fun forgetPaperCamerasUnder(path: String) {
        val prefix = path.trim('/')
        if (prefix.isEmpty()) return
        val next = paperViews.filterKeys { it != prefix && !it.startsWith("$prefix/") }
        if (next.size == paperViews.size) return
        paperViews = next
        graph.writePaperViews(ch.fasrv.fanotes.desk.serializePaperViewMemory(paperViews))
    }

    private fun remapPaperCameras(from: String, to: String) {
        val next = paperViews.mapKeys { (key, _) -> remapPath(key, from, to) ?: key }
        if (next == paperViews) return
        paperViews = next
        graph.writePaperViews(ch.fasrv.fanotes.desk.serializePaperViewMemory(paperViews))
    }

    fun askDelete(path: String, folder: Boolean, name: String) {
        askConfirm(
            ch.fasrv.fanotes.desk.PendingConfirm("In den Papierkorb", ch.fasrv.fanotes.desk.vaultDeleteMessage(folder, name) { ch.fasrv.fanotes.desk.ChromeText.ui(it) }, "Verschieben"),
        ) { delete(path) }
    }

    fun restylePlacedNoteLink(id: String, style: String) {
        val source = open.value ?: return
        val current = noteLinks.value.find { it.id == id } ?: return
        val next = try {
            ch.fasrv.fanotes.desk.restyleNoteLink(current, style)
        } catch (error: IllegalArgumentException) {
            message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Verlinkung konnte nicht geändert werden.")
            return
        }
        val links = noteLinks.value.map { if (it.id == id) next else it }
        val payload = (source.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
        payload.put("noteLinks", ch.fasrv.fanotes.desk.noteLinksJson(links))
        open.value = source.copy(payload = payload)
        noteLinks.value = links
        noteChanged()
    }

    fun askRemoveNoteLink(id: String) {
        askConfirm(
            ch.fasrv.fanotes.desk.PendingConfirm("Verlinkung entfernen", ch.fasrv.fanotes.desk.noteLinkRemoveMessage(), "Entfernen"),
        ) { removePlacedNoteLink(id) }
    }

    fun removePlacedNoteLink(id: String) {
        val source = open.value ?: return
        val links = try {
            ch.fasrv.fanotes.desk.removeNoteLink(noteLinks.value, id)
        } catch (error: IllegalArgumentException) {
            message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Verlinkung konnte nicht entfernt werden.")
            return
        }
        val payload = (source.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
        payload.put("noteLinks", ch.fasrv.fanotes.desk.noteLinksJson(links))
        open.value = source.copy(payload = payload)
        noteLinks.value = links
        noteChanged()
    }

    fun placeWorksheetBox(worksheetId: String, page: Int, localX: Double, localY: Double, onPlaced: (String) -> Unit) {
        if (open.value?.worksheets?.contains(worksheetId) != true) return
        val id = java.util.UUID.randomUUID().toString()
        val box = ch.fasrv.fanotes.desk.placeWorksheetTextBox(page, localX, localY, id)
        viewModelScope.launch {
            val error = try {
                writingSheets { io -> insertWorksheetBox(io, worksheetId, box) }
            } catch (error: Exception) {
                return@launch boxNotWritten(error)
            }
            if (error != null) {
                message.value = error
                return@launch
            }
            worksheetBoxes.value = worksheetBoxes.value + ch.fasrv.fanotes.desk.AnchoredBox(worksheetId, box)
            refreshOverlays()
            onPlaced(id)
        }
    }

    fun removeWorksheetBox(id: String) {
        val worksheet = worksheetBoxes.value.firstOrNull { it.box.id == id }?.worksheetId ?: return
        if (open.value?.worksheets?.contains(worksheet) != true) return
        viewModelScope.launch {
            try {
                writingSheets { io ->
                    deleteWorksheetBox(io, worksheet, id)
                    pendingBoxText.remove(worksheet to id)
                }
            } catch (error: Exception) {
                return@launch boxNotWritten(error)
            }
            worksheetBoxes.value = worksheetBoxes.value.filterNot { it.box.id == id }
            refreshOverlays()
        }
    }

    fun updateWorksheetBox(id: String, text: String) {
        val invalid = ch.fasrv.fanotes.desk.worksheetBoxTextError(text)
        if (invalid != null) {
            message.value = invalid
            return
        }
        // A box of the note before, or one that is gone: there is no sheet it belongs to.
        val shown = worksheetBoxes.value.firstOrNull { it.box.id == id } ?: return
        if (open.value?.worksheets?.contains(shown.worksheetId) != true) return
        val key = shown.worksheetId to id
        val edit = BoxEdit(shown.box.copy(text = text))
        pendingBoxText[key] = edit
        worksheetBoxes.value = worksheetBoxes.value.map { anchored ->
            if (anchored === shown) anchored.copy(box = edit.box) else anchored
        }
        viewModelScope.launch {
            try {
                writingSheets { io -> writeBoxText(io, key, edit) }
            } catch (error: Exception) {
                boxNotWritten(error)
            }
        }
    }

    private fun boxNotWritten(error: Exception) {
        if (error is kotlinx.coroutines.CancellationException) throw error
        message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Textfeld konnte nicht gespeichert werden.")
    }

    /** Retry failed typing before giving up the page. No caller holds the worksheet lock. */
    private suspend fun finishSheetEdits() {
        sheetsWritten()
        if (pendingBoxText.isEmpty()) return
        val retry = pendingBoxText.toMap()
        val note = open.value ?: throw java.io.IOException(SAVE_FAILED_NOTICE)
        val text = markdown.value
        val document = session.document
        var failure: Exception? = null
        val kept = writingSheets { io ->
            val missing = mutableMapOf<Pair<String, String>, BoxEdit>()
            for ((key, edit) in retry) {
                try {
                    writeBoxText(io, key, edit)
                } catch (_: UnreadableVaultFileException) {
                    if (pendingBoxText[key] === edit) missing[key] = edit
                } catch (error: Exception) {
                    if (error is kotlinx.coroutines.CancellationException) throw error
                    if (failure == null) failure = error
                }
            }
            // A missing or broken record may never return. Keep the text in a separate copy that a note save cannot clear.
            if (missing.isEmpty()) return@writingSheets false
            val recovered = text + missing.values.joinToString("\n\n", prefix = "\n\n") { it.box.text }
            graph.noteRecovery.write(
                note.path, recovered, document, isoNow(), note.payload,
                graph.noteRecovery.newFile(note.path), ch.fasrv.fanotes.vault.NoteMark.of(note),
            )
            missing.forEach { (key, edit) -> pendingBoxText.remove(key, edit) }
            true
        }
        if (kept) message.value = workKept(note.title)
        sheetsWritten()
        if (pendingBoxText.isNotEmpty()) throw (failure ?: java.io.IOException(SAVE_FAILED_NOTICE))
    }

    private fun writeBoxText(io: VaultIo, key: Pair<String, String>, edit: BoxEdit) {
        if (pendingBoxText[key] !== edit) return
        val (worksheet, id) = key
        val path = ".fanotes/worksheets/$worksheet.json"
        val raw = io.read(path)?.decodeToString() ?: throw UnreadableVaultFileException(path)
        val root = parseVaultMetaOrNull(raw, ::parseJson) as? JsonValue.Obj ?: throw UnreadableVaultFileException(path)
        val boxes = sheetBoxes(root, path)
        val box = boxes.items.firstOrNull { (it as? JsonValue.Obj)?.string("id") == id } as? JsonValue.Obj
        // A deletion elsewhere raced this keystroke. Restore the box as shown, leaving other changes alone.
        if (box == null) boxes.items += boxJson(edit.box)
        else box.put("text", ch.fasrv.fanotes.json.jsonString(edit.box.text))
        root.put("textBoxes", boxes)
        root.put("updatedAt", ch.fasrv.fanotes.json.jsonString(isoNow()))
        io.write(path, root.stringify().encodeToByteArray())
        pendingBoxText.remove(key, edit)
    }

    private fun sheetBoxes(root: JsonValue.Obj, path: String): JsonValue.Arr =
        when (val boxes = root["textBoxes"]) {
            null -> JsonValue.Arr()
            is JsonValue.Arr -> boxes
            else -> throw UnreadableVaultFileException(path)
        }

    private fun boxJson(box: ch.fasrv.fanotes.desk.WorksheetBox) =
        ch.fasrv.fanotes.json.jsonObject(
            "id" to ch.fasrv.fanotes.json.jsonString(box.id),
            "page" to ch.fasrv.fanotes.json.jsonNumber(box.page.toDouble()),
            "x" to ch.fasrv.fanotes.json.jsonNumber(box.x),
            "y" to ch.fasrv.fanotes.json.jsonNumber(box.y),
            "width" to ch.fasrv.fanotes.json.jsonNumber(box.width),
            "text" to ch.fasrv.fanotes.json.jsonString(box.text),
            "fontSize" to ch.fasrv.fanotes.json.jsonNumber(box.fontSize),
        )

    private fun insertWorksheetBox(io: VaultIo, worksheetId: String, box: ch.fasrv.fanotes.desk.WorksheetBox): String? {
        val path = ".fanotes/worksheets/$worksheetId.json"
        val raw = io.read(path)?.decodeToString() ?: return "Das Arbeitsblatt wurde nicht gefunden."
        val root = parseVaultMetaOrNull(raw, ::parseJson) as? JsonValue.Obj ?: return "Die Arbeitsblattdaten sind beschädigt."
        val boxes = sheetBoxes(root, path)
        if (boxes.items.size >= 2000) return "Das Arbeitsblatt enthält zu viele Textfelder."
        boxes.items += boxJson(box)
        root.put("textBoxes", boxes)
        root.put("updatedAt", ch.fasrv.fanotes.json.jsonString(isoNow()))
        io.write(path, root.stringify().encodeToByteArray())
        return null
    }

    private fun deleteWorksheetBox(io: VaultIo, worksheetId: String, id: String) {
        val path = ".fanotes/worksheets/$worksheetId.json"
        val raw = io.read(path)?.decodeToString() ?: throw UnreadableVaultFileException(path)
        val root = parseVaultMetaOrNull(raw, ::parseJson) as? JsonValue.Obj ?: throw UnreadableVaultFileException(path)
        val boxes = root.array("textBoxes") ?: throw UnreadableVaultFileException(path)
        boxes.items.removeAll { (it as? ch.fasrv.fanotes.json.JsonValue.Obj)?.string("id") == id }
        root.put("textBoxes", boxes)
        root.put("updatedAt", ch.fasrv.fanotes.json.jsonString(isoNow()))
        io.write(path, root.stringify().encodeToByteArray())
    }

    fun flatNotes(): List<VaultNode> {
        val found = mutableListOf<VaultNode>()
        fun visit(nodes: List<VaultNode>) {
            for (node in nodes) {
                // Stories open in the writing mode; they are not notes the note screens can read.
                if (node.kind == NoteKind.FOLDER) visit(node.children) else if (node.kind != NoteKind.STORY) found += node
            }
        }
        visit(tree.value)
        return found
    }

    fun swipe(direction: Int) {
        val notes = flatNotes()
        val index = notes.indexOfFirst { it.path == open.value?.path }
        val next = notes.getOrNull(index + direction) ?: return
        openPath(next.path)
    }

    private fun publishBusy() {
        val note = open.value ?: return
        val famd = if (note.path.endsWith(".famd")) note.path else companionPath(note.path, ".famd")
        graph.busy.set(EDITOR_BUSY_OWNER, setOf(note.path, famd) + note.inkRecordPaths())
    }

    private var backdropGeneration = 0
    private var backdropJob: Job? = null

    private suspend fun loadBackdrop(note: OpenNote) {
        // A newer load (another note, a re-attached sheet) supersedes this one, also while its PDF still renders.
        val generation = ++backdropGeneration
        backdropJob?.cancel()
        backdropJob = null
        releaseBackdrop(backdrop.value)
        backdrop.value = emptyList()
        refreshPdfOutline(note)
        // A PDF note's sheet keeps the size that places its pages (see InkSession.fixedSheet).
        session.fixedSheet = note.kind == NoteKind.PDF
        if (note.kind == NoteKind.PDF) {
            loadPdfBackdrop(note, generation)
            return
        }
        val slices = withContext(Dispatchers.Default) { renderWorksheet(note) }
        if (generation != backdropGeneration) {
            slices.forEach { it.bitmap?.recycle() }
            return
        }
        backdrop.value = slices
    }

    /**
     * Renders the note PDF page by page and shows the first pages as soon as they are drawn instead of after the
     * last one. Returns once the first pages are on screen (or the PDF failed or needs a password); the rest keeps
     * rendering in [backdropJob]. The final pages, sizes and page height are the same as a render in one go.
     */
    /** Which PDF [note] was opened with: read once in the background, so that a save never puts the ink beside another one. */
    private fun rememberPdf(note: OpenNote) {
        val pdf = note.pdf?.takeIf { it.hash == null } ?: return
        viewModelScope.launch(Dispatchers.IO) { runCatching { pdf.remember(graph.vault, note.path) } }
    }

    private suspend fun loadPdfBackdrop(note: OpenNote, generation: Int) {
        rememberPdf(note)
        val firstShown = kotlinx.coroutines.CompletableDeferred<Unit>()
        backdropJob = viewModelScope.launch {
            try {
                streamPdf(note, generation) { firstShown.complete(Unit) }
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                // Before the first page the caller reports it, as when the whole PDF rendered in one call.
                if (!firstShown.completeExceptionally(error) && generation == backdropGeneration) {
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Notiz konnte nicht geöffnet werden.")
                }
            } finally {
                firstShown.complete(Unit)
            }
        }
        firstShown.await()
    }

    /**
     * Opens the note PDF for on-demand page rendering ([PdfPageStore]): reads every page's size (the layout of the
     * ink needs them all), places the pages, draws the first one at screen width and shows the note. The other pages
     * are drawn by the store when a view scrolls near them, and dropped again when far away, so neither the time to
     * open nor the memory grows with the page count, and every page of a long PDF shows (not only the first 40).
     */
    private suspend fun streamPdf(note: OpenNote, generation: Int, onFirstShown: () -> Unit) {
        var store: PdfPageStore? = null
        var shown = false
        try {
            withContext(Dispatchers.Default) {
                val bytes = notePdfBytes(note.path) ?: return@withContext
                val file = File.createTempFile("fanotes-pdf", ".pdf")
                var kept = false
                try {
                    file.writeBytes(bytes)
                    val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                    try {
                        val renderer = try {
                            openNotePdf(descriptor)
                        } catch (error: Exception) {
                            if (error is kotlinx.coroutines.CancellationException) throw error
                            if (!ch.fasrv.fanotes.desk.pdfNeedsPassword(error.javaClass.simpleName, error.message.orEmpty())) throw error
                            pdfNeedsPassword.value = true
                            pdfPasswordRejected.value = pdfPassword.isNotEmpty()
                            return@withContext
                        }
                        pdfNeedsPassword.value = false
                        pdfPasswordRejected.value = false
                        // Every page is laid out where the desktop shows it, so ink on any page stays on its page.
                        val rendered = try {
                            readRenderedPdfPages(renderer, bytes)
                        } catch (error: Throwable) {
                            renderer.close()
                            throw error
                        }
                        val sideExists: Boolean
                        var setup: ch.fasrv.fanotes.ink.PdfNoteInkSetup
                        val opened = try {
                            sideExists = graph.vault.read(pdfSideCompanionPath(note.path)) != null
                            setup = ch.fasrv.fanotes.ink.preparePdfNoteInk(note.document, note.payload, rendered, sideExists, isoNow())
                            PdfPageStore(RendererPageSource(renderer, descriptor, file, setup.turns), pdfPageAspects(setup.pages), pdfPageBudget())
                        } catch (error: Throwable) {
                            renderer.close()
                            throw error
                        }
                        kept = true
                        store = opened
                        ensureActive()
                        val current = withContext(Dispatchers.Main) {
                            if (generation != backdropGeneration) return@withContext false
                            setup = settlePdfInk(note, setup, rendered, sideExists)
                            backdrop.value = placePdfSlices(emptyList(), setup.pages, opened)
                            shown = true
                            true
                        }
                        if (!current) return@withContext
                        // The view asks for the pages it shows on its first frame; the first page is usually among
                        // them, so it is drawn now at screen width instead of waiting for that frame.
                        opened.warm(0, ch.fasrv.fanotes.desk.pdfRenderWidth(getApplication<Application>().resources.displayMetrics.widthPixels.toFloat()))
                        withContext(Dispatchers.Main) { onFirstShown() }
                    } finally {
                        if (!kept) descriptor.close()
                    }
                } finally {
                    if (!kept) file.delete()
                }
            }
        } finally {
            // A store never shown (superseded, cancelled, failed) is not on any canvas.
            if (!shown) store?.close()
        }
    }

    /**
     * Frees what a backdrop holds once it is replaced: worksheet bitmaps are recycled as before, a PDF's page store
     * is closed (its bitmaps go to the GC, so a view still drawing the old list for a frame never meets a recycled one).
     */
    private fun releaseBackdrop(slices: List<BackdropSlice>) {
        slices.forEach { if (it.pdf == null) it.bitmap?.recycle() }
        slices.mapNotNullTo(HashSet()) { it.pdf }.forEach { it.close() }
    }

    /** Bytes of page bitmaps one open PDF may keep (see [ch.fasrv.fanotes.desk.pdfCacheBudgetBytes]). */
    private fun pdfPageBudget(): Long {
        val activity = getApplication<Application>().getSystemService(android.app.ActivityManager::class.java)
        return ch.fasrv.fanotes.desk.pdfCacheBudgetBytes(activity?.memoryClass ?: 128, activity?.isLowRamDevice == true)
    }

    /**
     * Puts the open PDF note's ink in the desktop frame before its pages are shown: a note without ink gets the
     * desktop sheet, ink an older tablet build wrote in its own frame is moved once (and saved with the next edit,
     * carrying the record of the move), and an unmarked note of a PDF with turned pages records its frame on the next
     * save, decided as the desktop decides it. Runs on the main thread, against the editor's current ink.
     */
    internal fun settlePdfInk(
        note: OpenNote,
        prepared: ch.fasrv.fanotes.ink.PdfNoteInkSetup,
        rendered: List<ch.fasrv.fanotes.ink.PdfRenderedPage>,
        sideExists: Boolean,
    ): ch.fasrv.fanotes.ink.PdfNoteInkSetup {
        if (unloaded.value?.path == note.path) {
            session.replace(prepared.document)
            canvasToken.value += 1
        }
        if (open.value?.path != note.path) return prepared
        // Ink written while the pages were still loading: decide again from what the editor holds now.
        val setup = if (session.document === note.document) prepared else {
            ch.fasrv.fanotes.ink.preparePdfNoteInk(session.document, note.payload, rendered, sideExists, isoNow())
        }
        if (setup.document !== session.document) session.replace(setup.document)
        pdfLayouts.opened(note.path, setup)
        val marker = setup.markerToRecord
        val current = open.value
        if (marker != null && current != null && current.payload.double("pdfFrame") == null) {
            val payload = current.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj
            payload.put("pdfFrame", ch.fasrv.fanotes.json.jsonNumber(marker.toDouble()))
            open.value = current.copy(payload = payload)
        }
        if (setup.moved) canvasToken.value += 1
        return setup
    }

    private val pdfLayouts = PdfLayoutRecord()

    private fun pdfSideCompanionPath(path: String) = ".fanotes/pdf-side/${path.trim('/')}.famd"

    fun submitPdfPassword(value: String) {
        pdfPassword = value
        pdfPasswordRejected.value = false
        val note = open.value ?: return
        if (note.kind != NoteKind.PDF) return
        viewModelScope.launch { loadBackdrop(note) }
    }

    private fun openNotePdf(descriptor: ParcelFileDescriptor): PdfRenderer {
        val password = pdfPassword
        if (password.isNotEmpty() && android.os.Build.VERSION.SDK_INT >= 35) {
            val params = android.graphics.pdf.LoadParams.Builder().setPassword(password).build()
            return PdfRenderer(descriptor, params)
        }
        return PdfRenderer(descriptor)
    }

    private fun renderWorksheet(note: OpenNote): List<BackdropSlice> {
        val slices = ArrayList<BackdropSlice>()
        for (id in note.worksheets) {
            val record = graph.vault.read(".fanotes/worksheets/$id.json")?.decodeToString() ?: continue
            val json = parseJson(record) as? JsonValue.Obj ?: continue
            val source = json.string("sourceRelativePath") ?: continue
            val bytes = graph.vault.read(source) ?: continue
            val title = json.string("title").orEmpty().ifBlank { "Arbeitsblatt" }
            val kind = json.string("kind").orEmpty()
            if (kind == "pdf" || source.endsWith(".pdf", true)) {
                slices += renderWorksheetPdf(id, title, bytes)
            } else {
                val bitmap = SampledImage.decode(bytes) ?: continue
                slices += BackdropSlice(
                    topPagePx = 0f,
                    heightPagePx = bitmap.height.toFloat(),
                    widthPagePx = bitmap.width.toFloat(),
                    bitmap = bitmap,
                    worksheetId = id,
                    label = title,
                    page = 1,
                    placement = ch.fasrv.fanotes.desk.readSheetPlacement(json),
                    storedAspect = ch.fasrv.fanotes.desk.readSheetAspect(json),
                )
            }
        }
        return slices
    }

    /** One card per PDF page, capped like the note PDF renderer. */
    private fun renderWorksheetPdf(id: String, title: String, bytes: ByteArray): List<BackdropSlice> {
        val file = java.io.File.createTempFile("fanotes-worksheet", ".pdf")
        val built = ArrayList<BackdropSlice>()
        return try {
            file.writeBytes(bytes)
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                PdfRenderer(descriptor).use { renderer ->
                    val count = renderer.pageCount.coerceAtMost(ch.fasrv.fanotes.desk.PDF_NOTE_PAGE_CAP)
                    for (index in 0 until count) {
                        val page = renderer.openPage(index)
                        try {
                            val (width, height) = ch.fasrv.fanotes.desk.worksheetPdfPageSize(page.width, page.height, count)
                            val bitmap = try {
                                android.graphics.Bitmap.createBitmap(width, height, android.graphics.Bitmap.Config.ARGB_8888)
                            } catch (_: OutOfMemoryError) {
                                break
                            }
                            android.graphics.Canvas(bitmap).drawColor(android.graphics.Color.WHITE)
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            built += BackdropSlice(
                                topPagePx = 0f,
                                heightPagePx = height.toFloat(),
                                widthPagePx = width.toFloat(),
                                bitmap = bitmap,
                                worksheetId = id,
                                label = if (index == 0) title else "",
                                page = index + 1,
                            )
                        } finally {
                            page.close()
                        }
                    }
                }
            }
            built
        } catch (_: Exception) {
            built.forEach { it.bitmap?.recycle() }
            emptyList()
        } catch (_: OutOfMemoryError) {
            built.forEach { it.bitmap?.recycle() }
            emptyList()
        } finally {
            file.delete()
        }
    }

    val destination = MutableStateFlow("notes")
    val openTabs = MutableStateFlow<List<String>>(emptyList())
    val expandedFolders = MutableStateFlow(parseExpandedFolders(graph.readExpandedFolders(graph.vaultId)))
    val pinnedTabs = MutableStateFlow<Set<String>>(emptySet())
    val noteTrail = MutableStateFlow(NoteTrail())
    val closedTabs = MutableStateFlow<List<String>>(emptyList())
    val searchQuery = MutableStateFlow("")
    val searchHits = MutableStateFlow<List<SearchHit>>(emptyList())

    /** The words [searchHits] belongs to: right after typing they are still those of the words before. */
    val searchHitsFor = MutableStateFlow("")
    val homework = MutableStateFlow(HomeworkDocument(emptyList()))
    private val typedTasks = HashMap<String, TypedTask>()

    /** What was typed for a new task and not added yet; each vault has its own. */
    internal fun typedTask() = typedTasks.getOrPut(graph.vaultId) { TypedTask() }

    /** The Tasks page opens: a form without title and notes starts anew, with no date of an older task. */
    internal fun openTaskForm() { if (typedTasks[graph.vaultId]?.empty == true) typedTasks.remove(graph.vaultId) }

    private val editedTasks = androidx.compose.runtime.mutableStateMapOf<String, TypedTask>()

    /** The open change of the task [id], or null. */
    internal fun editedTask(id: String) = editedTasks["${graph.vaultId}\n$id"]

    /** Changed forms, by task, of the tasks that are not among [shown]: deleted meanwhile, or not in the chosen list. */
    internal fun editedTasksBeside(shown: Set<String>) = editedTasks.filter { (key, typed) -> key.substringBefore('\n') == graph.vaultId && key.substringAfter('\n') !in shown && typed.changed }
        .mapKeys { it.key.substringAfter('\n') }

    internal fun editTask(task: HomeworkTask) { editedTasks.getOrPut("${graph.vaultId}\n${task.id}") { TypedTask(task) } }

    internal fun closeEditedTask(id: String) { editedTasks.remove("${graph.vaultId}\n$id") }

    internal val listUndo = MutableStateFlow<ListUndo?>(null)

    private fun offerUndo(notice: String, undo: () -> Unit) {
        listUndo.value = ListUndo(notice, graph.vaultId, undo)
        message.value = notice
    }

    fun undoListChange() {
        val last = listUndo.value ?: return
        listUndo.value = null
        message.value = null
        if (last.vault == graph.vaultId) last.undo()
    }
    val calendar = MutableStateFlow(emptyCalendar())
    val books = MutableStateFlow<List<SubjectBook>>(emptyList())
    val folderColors = MutableStateFlow<Map<String, String>>(emptyMap())
    val tagIndex = MutableStateFlow<Map<String, List<String>>>(emptyMap())
    val tagFilter = MutableStateFlow<String?>(null)
    val backlinks = MutableStateFlow<List<Backlink>>(emptyList())
    val noteHistory = MutableStateFlow<List<HistorySnapshot>>(emptyList())

    /** Versions under the open note's path that are surely of another note, which had the name before. */
    val otherNoteHistory = MutableStateFlow<List<HistorySnapshot>>(emptyList())
    val historyOpen = MutableStateFlow(false)
    val historyBusy = MutableStateFlow(false)
    val historyComparison = MutableStateFlow<Pair<String, String>?>(null)
    val study = MutableStateFlow<StudyPicture?>(null)

    /**
     * Settings → Statistik. Computed off the main thread, kept per file in app storage (path, size and
     * modification time, no expiry) so opening the page again reads only what changed, cancelled on leave.
     */
    val vaultStats = MutableStateFlow<ch.fasrv.fanotes.desk.VaultStats?>(null)
    val vaultStatsProgress = MutableStateFlow<ch.fasrv.fanotes.desk.StatsProgress?>(null)
    val vaultStatsFailed = MutableStateFlow(false)
    /** Statistik: "Dieses Gerät" instead of "Alle Geräte" (the sum over the account's devices). */
    val statsThisDevice = MutableStateFlow(false)

    fun showStatsOfThisDevice(value: Boolean) {
        if (statsThisDevice.value == value) return
        statsThisDevice.value = value
        statsFreshAt = -1L
        loadVaultStats()
    }
    private var statsJob: kotlinx.coroutines.Job? = null
    private var statsLoader: ch.fasrv.fanotes.desk.VaultStatsLoader? = null
    private var statsLoaderVault: ch.fasrv.fanotes.vault.VaultIo? = null

    /** Bumped on every start and cancel, so a run that was cancelled cannot overwrite what a newer one shows. */
    private var statsGeneration = 0

    /** [android.os.SystemClock.elapsedRealtime] when a run last finished completely, or -1. */
    private var statsFreshAt = -1L

    /** Anything the run itself does not catch (it catches exceptions and running out of memory) ends the page in its failed state, not the app. */
    private val statsErrors = kotlinx.coroutines.CoroutineExceptionHandler { _, error ->
        diagnostics.recordError(error)
        vaultStatsFailed.value = true
        vaultStatsProgress.value = null
    }

    fun loadVaultStats(force: Boolean = false) {
        val io = graph.vault
        val sameVault = statsLoader != null && statsLoaderVault === io
        // The page is opened again right after a complete run (a rotation, a quick return): nothing to do.
        if (!force && sameVault && statsJob?.isActive != true && !vaultStatsFailed.value &&
            statsFreshAt >= 0 && android.os.SystemClock.elapsedRealtime() - statsFreshAt < STATS_FRESH_MS
        ) return
        statsJob?.cancel()
        val loader = statsLoader?.takeIf { sameVault }
            ?: ch.fasrv.fanotes.desk.VaultStatsLoader(io, cache = graph.statsCache()).also { statsLoader = it; statsLoaderVault = io }
        val recorder = graph.accountStats()
        loader.accountTotals = { exists -> recorder.totals(statsThisDevice.value, exists) }
        // Another vault: the numbers on screen are not its numbers.
        if (!sameVault) { vaultStats.value = null; statsFreshAt = -1L }
        val generation = ++statsGeneration
        vaultStatsFailed.value = false
        vaultStatsProgress.value = ch.fasrv.fanotes.desk.StatsProgress("tree", 0, 0)
        statsJob = viewModelScope.launch(statsErrors) {
            try {
                val done = loader.load(force, onProgress = { if (generation == statsGeneration) vaultStatsProgress.value = it }) { stats, progress ->
                    if (generation == statsGeneration) {
                        vaultStats.value = stats
                        vaultStatsProgress.value = progress
                    }
                }
                if (generation == statsGeneration) {
                    diagnostics.setVault(done.totals.notes.toLong(), done.totals.bytes)
                    statsFreshAt = android.os.SystemClock.elapsedRealtime()
                    vaultStatsProgress.value = null
                }
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                failVaultStats(generation, error)
            } catch (error: OutOfMemoryError) {
                failVaultStats(generation, error)
            }
        }
    }

    private fun failVaultStats(generation: Int, error: Throwable) {
        if (generation != statsGeneration) return
        diagnostics.recordError(error)
        vaultStatsFailed.value = true
        vaultStatsProgress.value = null
    }

    /** The Statistik page was left: stop reading the vault. Keeps what was computed. */
    fun cancelVaultStats() {
        statsGeneration += 1
        statsJob?.cancel()
        statsJob = null
        vaultStatsProgress.value = null
    }

    val diagnostics: ch.fasrv.fanotes.desk.DiagnosticsClient get() = graph.diagnostics

    /** For the settings card of the journal on this tablet, whose report also says how the app stands. */
    internal val journalGraph: AppGraph get() = graph

    private var diagnosticsJob: kotlinx.coroutines.Job? = null

    /**
     * At most one report a day, and only while a toggle is on. With both off this does nothing at all:
     * no vault access, no job. When a report is due it takes the vault size from what is already known
     * (this session's statistics, the saved ones, the explorer tree) and never walks the vault.
     */
    private fun diagnosticsTick() {
        diagnosticsJob?.cancel()
        diagnosticsJob = null
        if (!diagnostics.enabled()) return
        diagnosticsJob = viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                diagnostics.runDailyCheck {
                    val current = vaultStats.value?.takeIf { statsLoaderVault === graph.vault }?.let {
                        ch.fasrv.fanotes.desk.StatsSummary(it.totals.notes.toLong(), it.totals.bytes, it.generatedAt)
                    }
                    ch.fasrv.fanotes.desk.diagnosticsFigures(
                        current,
                        ch.fasrv.fanotes.desk.readStatsSummary(graph.statsCache()),
                        ch.fasrv.fanotes.vault.censusNotes(tree.value).notes,
                    )
                }
            }
        }
    }

    init {
        diagnostics.markStartupReady(android.os.SystemClock.elapsedRealtime() - android.os.Process.getStartElapsedRealtime())
        viewModelScope.launch {
            // The explorer tree is the vault size when no statistics were saved, so give it a moment to load first.
            var waitedMs = 0L
            while (!treeLoaded && waitedMs < 30_000) {
                kotlinx.coroutines.delay(500)
                waitedMs += 500
            }
            while (true) {
                diagnosticsTick()
                kotlinx.coroutines.delay(6L * 60 * 60 * 1000)
            }
        }
    }
    val deskSettings = MutableStateFlow(graph.readDesk())
    val spellingLanguage = MutableStateFlow("unknown")
    val spellingEpoch = MutableStateFlow(0)
    private val spellingSession = ch.fasrv.fanotes.desk.SpellingSession()

    fun reportSpellingLanguage(code: String) {
        if (spellingLanguage.value != code) spellingLanguage.value = code
    }

    fun spellingAcceptedWords(): Set<String> =
        ch.fasrv.fanotes.desk.personalSpellWords(deskSettings.value["spell-personal"]) + spellingSession.snapshot()

    fun learnSpellingWord(word: String) {
        val next = ch.fasrv.fanotes.desk.addPersonalSpellWord(deskSettings.value["spell-personal"], word) ?: return
        updateDesk("spell-personal", next)
        spellingEpoch.value += 1
    }

    fun ignoreSpellingWord(word: String) {
        if (spellingSession.ignore(word)) spellingEpoch.value += 1
    }

    fun spellingDeclined(word: String) = spellingSession.isDeclined(word)

    fun declineAutocorrectWord(word: String) {
        spellingSession.decline(word)
    }
    val customCss = MutableStateFlow(graph.readCustomCss())
    val splitPath = MutableStateFlow<String?>(null)

    /** This screen's entry in [AppGraph.openNotes]: the notes in its editor and split view (the conversion skips them). */
    private val openNotesOwner = "screen:" + java.util.UUID.randomUUID()

    init {
        viewModelScope.launch {
            combine(open, splitPath) { note, split -> editorFiles(note?.path) + editorFiles(split) }
                .distinctUntilChanged()
                .collect { graph.openNotes.set(openNotesOwner, it) }
        }
    }

    /** At once, before a hold on the note is released: the collector above runs a little later. */
    private fun publishOpenNotes() = graph.openNotes.set(openNotesOwner, editorFiles(open.value?.path) + editorFiles(splitPath.value))

    private fun editorFiles(path: String?): Set<String> =
        if (path == null) emptySet() else setOf(path, companionPath(path, ".famd"), companionPath(path, ".md"))

    val unsaved = MutableStateFlow(false)
    val savePhase = MutableStateFlow("saved")
    val splitUnsaved = MutableStateFlow(false)
    val splitMarkdown = MutableStateFlow("")
    val splitFolded = MutableStateFlow<Set<Int>>(emptySet())

    init {
        viewModelScope.launch {
            combine(splitPath, splitMarkdown) { path, text -> path.orEmpty() to text }
                .distinctUntilChanged()
                .collect { reloadSplitPaperImages() }
        }
    }
    val splitSession = InkSession(newInkDocument("Spalte", "dots", isoNow()))
    /** Counts the changes of [splitSession] from outside its pane (a note put in, undo, a section folded): the pane draws its ink again. */
    val splitCanvasToken = MutableStateFlow(0)

    /**
     * Another number for another note in the second pane. Renamed, moved or read again it is the same note: its text field, the steps
     * to take back and the place on its page stay.
     */
    internal var splitTurn by androidx.compose.runtime.mutableIntStateOf(0)
        private set

    private fun replaceSplitInk(document: ch.fasrv.fanotes.ink.InkDocument) {
        splitSession.replace(document)
        splitCanvasToken.value += 1
    }

    private var splitNote: OpenNote? = null
        set(value) {
            field = value
            splitEditable.value = value != null
            if (value != null) splitUnloaded.value = null
        }

    /** The split shows a note that was read completely; without one its page takes no pen and no text. */
    val splitEditable = MutableStateFlow(false)
    /** The split note's text boxes as last read or saved there: the base its saves merge the disk against. */
    private var splitTextFieldBase: Pair<String, List<ch.fasrv.fanotes.desk.NoteTextField>>? = null
    private var splitSaveJob: kotlinx.coroutines.Job? = null
    private var splitSaveGeneration = 0
    private var splitGeneration = 0
    private var openedAtMs = 0L
    private var lastTypedAtMs: Long? = null
    private var lastStrokeEndedAtMs: Long? = null
    private var reveal: Pair<String, Double>? = null
    val aiPreview = MutableStateFlow<String?>(null)
    /** The note [aiPreview] was generated from; the preview is applied to that note only. */
    private var aiPreviewPath: String? = null
    private var aiPreviewSource: String? = null
    val aiBusy = MutableStateFlow(false)
    val aiOpen = MutableStateFlow(false)
    /** Set by the note editor while it is on screen; the AI actions read and change the text through it. */
    var aiEditor: AiEditorBridge? = null

    /** The page view that set [aiEditor] and [pageToolAction]; cleared when that page leaves the screen. */
    var attachedPage: Any? = null

    /** A panel of the pen tools lies over the page; [closePenCard] closes it. */
    val penCardOpen = MutableStateFlow(false)
    var closePenCard: (() -> Unit)? = null

    /** Drops the references to [page] (its Activity context with them) unless a newer page already replaced it. */
    fun detachPage(page: Any) {
        if (attachedPage !== page) return
        attachedPage = null
        penCardOpen.value = false
        closePenCard = null
        aiEditor = null
        selectAiArea = null
        aiAreaSelecting.value = false
        pageToolAction = null
        noteInsert.textHeight = null
        beforePageChange = {}
    }
    val aiActions = AiActionsController(
        scope = viewModelScope,
        settings = { deskSettings.value },
        runJob = { job, key, user -> runAiJob(job, key, user) },
        notes = { flatNotes().map { it.name to it.path } },
        title = { open.value?.title.orEmpty() },
        saveCustoms = { updateDesk("ai-custom-actions", it) },
        loadCustoms = { deskSettings.value["ai-custom-actions"] },
        bridge = { aiEditor },
        readsPictures = { job, key, user -> aiReadsPictures(job, key, user) },
        stop = { aiActionCall.getAndSet(null)?.cancel() },
        placeBox = { field ->
            storePlacedTextField(field)
            // The answer is read, not typed: its editor stays closed, so it shows formatted from its first line.
            if (noteTextFieldFocus.value == field.id) noteTextFieldFocus.value = null
            noteTextFields.value.any { it.id == field.id }
        },
        removeBox = { id -> removeNoteTextField(id) },
    )
    private val aiActionCall = java.util.concurrent.atomic.AtomicReference<okhttp3.Call?>(null)
    /** Starts "select an area" on the page that is on screen; set and cleared with [aiEditor]. */
    var selectAiArea: (() -> Unit)? = null
    /** True while the user drags the frame: Back ends the selection. */
    val aiAreaSelecting = MutableStateFlow(false)
    var cancelAiArea: () -> Unit = {}
    val settingsOpen = MutableStateFlow(false)
    val aiStatus = MutableStateFlow("")
    val aiModels = MutableStateFlow<List<ch.fasrv.fanotes.desk.AiListedModel>>(emptyList())
    /** State of the last connection test, for the status dot: unknown, testing, ready, idle (no model loaded) or error. */
    val aiConnection = MutableStateFlow("unknown")
    val paletteOpen = MutableStateFlow(false)
    val paletteNotes = MutableStateFlow(false)

    fun showPalette(notes: Boolean) {
        paletteNotes.value = notes
        paletteOpen.value = true
    }
    val linkPlacing = MutableStateFlow(false)
    val textFieldPlacing = MutableStateFlow(false)
    val placeTextFieldRequest = MutableStateFlow(0)
    val worksheetTextPlacing = MutableStateFlow(false)
    val worksheetTextRequest = MutableStateFlow(0)
    val settingsSection = MutableStateFlow("appearance")
    val settingsSectionRequest = MutableStateFlow(0)
    val placingSection = MutableStateFlow(false)
    val linkSelected = MutableStateFlow(false)
    val clearLinkRequest = MutableStateFlow(0)
    val placeLinkRequest = MutableStateFlow(0)
    val installedVersion: String = installedAppVersion(getApplication())

    init {
        ch.fasrv.fanotes.desk.migrateBetaToStable(deskSettings.value, installedVersion)?.let { migrated ->
            deskSettings.value = migrated
            graph.writeDesk(migrated)
        }
    }
    // The sideload updater's state (src/github/SelfUpdate.kt). The Play build never sets it.
    val updateLabel = MutableStateFlow("")
    val updateOffer = MutableStateFlow<ch.fasrv.fanotes.desk.AndroidUpdate?>(null)
    val updateBusy = MutableStateFlow(false)

    fun reportLinkChrome(placing: Boolean, selected: Boolean) {
        if (linkPlacing.value != placing) linkPlacing.value = placing
        if (linkSelected.value != selected) linkSelected.value = selected
    }

    fun requestPlaceLink() {
        if (open.value == null) {
            message.value = "Öffne zuerst eine Notiz, um eine Verlinkung zu setzen."
            return
        }
        destination.value = "notes"
        if (textFieldPlacing.value) {
            textFieldPlacing.value = false
            placeTextFieldRequest.value += 1
        }
        linkPlacing.value = !linkPlacing.value
        placeLinkRequest.value += 1
    }

    /** The next tap goes on the page: the "Mehr" panel, which covers most of it, closes. The slim find bars stay. */
    private fun uncoverPage() {
        if (editorMenu.value == "more") openEditorMenu(null)
    }

    /** Palette and toolbar both arm the ink placement. The note text stays unchanged. */
    private fun armTextFieldPlacement(after: ch.fasrv.fanotes.desk.DeskWork) {
        if (open.value == null) return
        uncoverPage()
        destination.value = "notes"
        if (linkPlacing.value) {
            linkPlacing.value = false
            placeLinkRequest.value += 1
        }
        if (worksheetTextPlacing.value) {
            worksheetTextPlacing.value = false
            worksheetTextRequest.value += 1
        }
        textFieldPlacing.value = after.textFieldPlacing
        placeTextFieldRequest.value += 1
    }

    /** Worksheet-layer text tool. Separate from a note text field. */
    fun toggleWorksheetText() {
        if (open.value?.worksheets.isNullOrEmpty()) return
        uncoverPage()
        if (textFieldPlacing.value) {
            textFieldPlacing.value = false
            placeTextFieldRequest.value += 1
        }
        worksheetTextPlacing.value = !worksheetTextPlacing.value
        worksheetTextRequest.value += 1
    }

    fun storePlacedTextField(field: ch.fasrv.fanotes.desk.NoteTextField) {
        val source = open.value ?: return
        val accepted = ch.fasrv.fanotes.desk.acceptPlacedTextField(noteTextFields.value, field)
        val placed = accepted.placed
        if (placed == null) {
            val toast = ch.fasrv.fanotes.desk.userVisibleToast(accepted.message)
            if (toast != null) message.value = toast
            return
        }
        val payload = ch.fasrv.fanotes.desk.writeNoteTextFields(source.payload, accepted.fields)
        open.value = source.copy(payload = payload)
        noteTextFields.value = accepted.fields
        textFieldPlacing.value = false
        placeTextFieldRequest.value += 1
        noteTextFieldFocus.value = placed.id
        noteChanged()
    }

    fun focusNoteTextField(id: String?) {
        noteTextFieldFocus.value = id
    }

    internal fun updateNoteTextFieldText(id: String, text: String, from: ShownPage = shownPage) {
        val here = shows(from) || (from.left?.note?.path == open.value?.path && noteTextFields.value.any { it.id == id })
        if (!here) return changeLeft(from) { it.withTextField(id, text) }
        val source = open.value ?: return
        val next = ch.fasrv.fanotes.desk.patchNoteTextField(noteTextFields.value, id, text = text)
        if (next == noteTextFields.value) return
        open.value = source.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(source.payload, next))
        noteTextFields.value = next
        noteChanged()
    }

    /** The box was dragged to [point]; [sheetAspect] is the height over width of a note sheet, null on a PDF page. */
    fun moveNoteTextField(id: String, point: ch.fasrv.fanotes.desk.NoteLinkPoint, sheetAspect: Double?) = placeNoteTextField(
        ch.fasrv.fanotes.desk.patchNoteTextField(noteTextFields.value, id, page = point.page, x = point.x, y = point.y, sheetAspect = sheetAspect),
    )

    fun widenNoteTextField(id: String, width: Double) =
        placeNoteTextField(ch.fasrv.fanotes.desk.patchNoteTextField(noteTextFields.value, id, width = width))

    private fun placeNoteTextField(next: List<ch.fasrv.fanotes.desk.NoteTextField>) {
        val source = open.value ?: return
        if (next == noteTextFields.value) return
        open.value = source.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(source.payload, next))
        noteTextFields.value = next
        noteChanged()
    }

    fun removeNoteTextField(id: String) {
        val source = open.value ?: return
        if (noteTextFields.value.none { it.id == id }) return
        // A tombstone keeps a desktop window or device that still has the box from bringing it back.
        val (payload, next) = ch.fasrv.fanotes.desk.deleteNoteTextFieldInPayload(
            ch.fasrv.fanotes.desk.writeNoteTextFields(source.payload, noteTextFields.value),
            noteTextFields.value,
            id,
        )
        open.value = source.copy(payload = payload)
        noteTextFields.value = next
        if (noteTextFieldFocus.value == id) noteTextFieldFocus.value = null
        noteChanged()
    }

    // ---- WP3: text-box styles, PDF text marks, outline, files shared in ----------------------------------------

    /** Boxes of the open note as last read from or saved to disk; the base of the per-box merge on save. */
    private var noteTextFieldBase: Pair<String, List<ch.fasrv.fanotes.desk.NoteTextField>>? = null

    private val textFieldPrefs by lazy {
        getApplication<Application>().getSharedPreferences("fanotes-text-fields", android.content.Context.MODE_PRIVATE)
    }

    /** Font size a new text field starts with: the size last chosen on this device (desktop `readLastNoteTextFieldFontSize`). */
    fun noteTextFieldFontSize(): Int =
        ch.fasrv.fanotes.desk.noteTextFieldFontSizeOrNull(textFieldPrefs.getInt("font-size", ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_FONT))
            ?: ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_FONT

    /** Toolbar of the open box: size, colour (null: default ink when [setColor]), bold. */
    fun styleNoteTextField(id: String, fontSize: Int?, setColor: Boolean, color: String?, bold: Boolean?) {
        val source = open.value ?: return
        val next = ch.fasrv.fanotes.desk.restyleNoteTextField(noteTextFields.value, id, fontSize, setColor, color, bold)
        if (next === noteTextFields.value) return
        ch.fasrv.fanotes.desk.noteTextFieldFontSizeOrNull(fontSize)?.let { textFieldPrefs.edit().putInt("font-size", it).apply() }
        open.value = source.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(source.payload, next))
        noteTextFields.value = next
        noteChanged()
    }

    /** A tick on a rendered task of a box writes back to its Markdown. */
    fun toggleNoteTextFieldTask(id: String, line: Int) {
        val field = noteTextFields.value.firstOrNull { it.id == id } ?: return
        val text = ch.fasrv.fanotes.desk.toggleNoteTextTask(field.text, line)
        if (text != field.text) updateNoteTextFieldText(id, text)
    }

    /** A tap on the header of a foldable block of a box at rest: open or closed is part of its Markdown, as in a note. */
    fun toggleNoteTextFieldFold(id: String, at: Int) {
        val field = noteTextFields.value.firstOrNull { it.id == id } ?: return
        ch.fasrv.fanotes.desk.toggleDetailsOpen(field.text, at)?.let { updateNoteTextFieldText(id, it) }
    }

    /**
     * The boxes were edited on while [sent] was written: those edits stay on top of what the save left on disk ([saved]),
     * and the next save compares with that. Compared with the boxes from before the save, a box deleted meanwhile (or a
     * text taken back) looked like one the disk had newly, and came back.
     */
    private fun keepNewerTextFields(sent: OpenNote, saved: OpenNote) {
        val live = open.value ?: return
        fun boxes(note: OpenNote) = ch.fasrv.fanotes.desk.parseNoteTextFields(note.payload.array("textFields"))
        val sentBoxes = boxes(sent)
        val stored = boxes(saved)
        val now = boxes(live)
        val next = ch.fasrv.fanotes.desk.mergeNoteTextFields(sentBoxes, now, stored)
        noteTextFieldBase = saved.path to ch.fasrv.fanotes.desk.noteTextFieldsKnown(sentBoxes, next, stored)
        if (next == now) return
        open.value = live.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(live.payload, next))
        noteTextFields.value = next
    }

    /** After a save that merged boxes from disk, the open note shows the merged list. */
    private fun adoptSavedTextFields(saved: OpenNote) {
        val fields = ch.fasrv.fanotes.desk.parseNoteTextFields(saved.payload.array("textFields"))
        noteTextFieldBase = saved.path to fields
        if (fields != noteTextFields.value) noteTextFields.value = fields
    }

    /** Desktop "Auswahl markieren" from an on-page selection; [nth] pins one occurrence of the quote. */
    fun markPdfText(page: Int, anchor: ch.fasrv.fanotes.desk.PdfSelectionAnchor, kind: String, color: String?) {
        if (open.value?.kind != NoteKind.PDF) return
        val marks = readPdfMarks(markdown.value)
        val next = addPdfMark(marks, page, anchor.quote, kind, anchor.nth, color, anchor.pre, anchor.post)
        if (next != marks) {
            pdfMarkHistory().record(marks, next, session.undoStamp, android.os.SystemClock.uptimeMillis())
            updateMarkdown(writePdfMarks(markdown.value, next))
        }
    }

    /** Takes the highlight off character [ranges] of [page] (selection "Markierung entfernen", the eraser). */
    fun unmarkPdfText(page: Int, pageText: String, ranges: List<IntRange>) {
        if (open.value?.kind != NoteKind.PDF) return
        val before = readPdfMarks(markdown.value)
        var marks = before
        for (range in ranges) marks = ch.fasrv.fanotes.desk.unmarkPdfRange(marks, page, pageText, range.first, range.last + 1)
        if (marks !== before) {
            // One eraser gesture calls this per word it reaches: merged into one undo step.
            pdfMarkHistory().record(before, marks, session.undoStamp, android.os.SystemClock.uptimeMillis(), merge = true)
            updateMarkdown(writePdfMarks(markdown.value, marks))
        }
    }

    /** The PDF for the on-page text layer; called off the main thread. */
    fun pdfBytesForText(path: String): ByteArray? = runCatching { notePdfBytes(path) }.getOrNull()

    /**
     * The PDF of a PDF note: the file itself, or `document.pdf` of a `.fanote`, streamed out of the archive by its
     * offset (the archive is not unpacked for it).
     */
    private fun notePdfBytes(path: String): ByteArray? {
        if (!ch.fasrv.fanotes.vault.isFanotePath(path)) return graph.vault.read(path)
        val out = java.io.ByteArrayOutputStream()
        return if (ch.fasrv.fanotes.vault.copyFanotePdf(graph.vault, path, out)) out.toByteArray() else null
    }

    fun pdfTextPassword(): String = pdfPassword

    /** Outline ("Gliederung") of the open PDF note; empty when it has none. */
    val pdfOutline = MutableStateFlow<List<ch.fasrv.fanotes.desk.PdfOutlineItem>>(emptyList())
    private var pdfOutlineJob: kotlinx.coroutines.Job? = null

    private fun refreshPdfOutline(note: OpenNote) {
        pdfOutlineJob?.cancel()
        if (note.kind != NoteKind.PDF) {
            pdfOutline.value = emptyList()
            pdfOutlineFor = null
            return
        }
        if (pdfOutlineFor == note.path) return
        pdfOutline.value = emptyList()
        pdfOutlineFor = null
        pdfOutlineJob = viewModelScope.launch {
            val items = withContext(Dispatchers.Default) {
                notePdfBytes(note.path)?.let { ch.fasrv.fanotes.desk.readPdfOutline(it) }.orEmpty()
            }
            if (open.value?.path == note.path) {
                pdfOutline.value = items
                pdfOutlineFor = note.path
            }
        }
    }

    private var pdfOutlineFor: String? = null

    /** A file another app shared or opened with FaNotes; null [bytes] means it was too large to take. */
    /** [source]: the share's copy in the app cache; it goes once the note is in the vault (A-73). */
    class IncomingFile(val name: String?, val mime: String?, val bytes: ByteArray?, val source: java.io.File? = null)

    /**
     * Files and text shared in ("Teilen", "Öffnen mit"): each becomes a note in the default folder, the way the desktop
     * imports PDFs, worksheets and Markdown files. The last one is opened.
     */
    fun importIncoming(files: List<IncomingFile>, sharedText: Pair<String?, String>? = null) {
        if (files.isEmpty() && sharedText == null) return
        viewModelScope.launch {
            val folder = ch.fasrv.fanotes.desk.pdfNoteImportParent(null, defaultCreateFolder())
            val paper = ch.fasrv.fanotes.desk.penSettings(deskSettings.value).paper
            var imported = 0
            var skipped = 0
            var tooLarge = 0
            var last: String? = null
            for ((index, file) in files.take(ch.fasrv.fanotes.vault.INCOMING_MAX_FILES).withIndex()) {
                val bytes = file.bytes
                if (bytes == null) {
                    tooLarge += 1
                    continue
                }
                val kind = ch.fasrv.fanotes.vault.incomingKind(file.name, file.mime)
                val name = ch.fasrv.fanotes.vault.incomingFileName(file.name, file.mime, kind, index)
                val path = try {
                    withContext(Dispatchers.IO) {
                        when (kind) {
                            ch.fasrv.fanotes.vault.IncomingKind.PDF -> graph.store.importUniquePdf(folder, name, bytes)
                            ch.fasrv.fanotes.vault.IncomingKind.IMAGE -> importSharedImage(folder, name, bytes, file.mime.orEmpty(), paper)
                            ch.fasrv.fanotes.vault.IncomingKind.MARKDOWN ->
                                graph.store.importMarkdownNote(folder, name, ch.fasrv.fanotes.vault.incomingMarkdownText(bytes), paper = paper)
                            ch.fasrv.fanotes.vault.IncomingKind.FANOTE -> graph.store.importFanote(folder, name, bytes, asArchive = graph.fanoteEnabled() && graph.newNotesAsArchives())
                            ch.fasrv.fanotes.vault.IncomingKind.UNSUPPORTED -> null
                        }
                    }
                } catch (_: Exception) {
                    null
                }
                if (path == null) skipped += 1 else {
                    imported += 1
                    last = path
                    file.source?.let { copy -> withContext(Dispatchers.IO) { copy.delete() } }
                }
            }
            val taken = imported
            if (sharedText != null && sharedText.second.isNotBlank()) {
                val (title, body) = ch.fasrv.fanotes.vault.sharedTextNote(sharedText.first, sharedText.second)
                val path = runCatching {
                    withContext(Dispatchers.IO) { graph.store.importMarkdownNote(folder, "$title.md", body, paper = paper) }
                }.getOrNull()
                if (path == null) skipped += 1 else {
                    imported += 1
                    last = path
                }
            }
            if (imported > 0) {
                openCreatedFolder(folder)
                refreshTree()
                last?.let { openPath(it, force = true) }
                showDestination("notes")
                graph.engine.notifyLocalChange()
            }
            message.value = if (files.size > ch.fasrv.fanotes.vault.INCOMING_MAX_FILES) ch.fasrv.fanotes.desk.chromeFormat("{1} von {2} Dateien übernommen.", "$taken", "${files.size}") { ch.fasrv.fanotes.desk.ChromeText.ui(it) }
            else ch.fasrv.fanotes.vault.incomingSummary(imported, skipped, tooLarge)
        }
    }

    /** A shared photo becomes a note with it as a worksheet; the name is numbered when taken. */
    private fun importSharedImage(folder: String, name: String, bytes: ByteArray, mime: String, paper: String): String {
        val stem = name.substringBeforeLast('.')
        val extension = name.substringAfterLast('.', "jpg")
        for (attempt in 1..50) {
            val candidate = if (attempt == 1) name else "$stem $attempt.$extension"
            try {
                return graph.store.importWorksheetNote(folder, candidate, bytes, mime, paper)
            } catch (_: IllegalStateException) {
                // Taken: try the next number.
            }
        }
        throw IllegalStateException("No free name for $name")
    }

    private fun loadStudyAnnotations(note: ch.fasrv.fanotes.vault.OpenNote?) {
        val list = ch.fasrv.fanotes.study.readStudyAnnotations(note?.payload)
        if (studyHistoryPath != note?.path) {
            studyHistoryPath = note?.path
            studyHistory.value = ch.fasrv.fanotes.study.AnnotationHistory()
        }
        if (list != studyAnnotations.value) studyAnnotations.value = list
    }

    private fun storeStudy(next: List<ch.fasrv.fanotes.study.StudyAnnotation>) {
        val source = open.value ?: return
        open.value = source.copy(payload = ch.fasrv.fanotes.study.writeStudyAnnotations(source.payload, next))
        studyAnnotations.value = next
        noteChanged()
    }

    /** One annotation edit = one undo step on the annotation stack (ink keeps its own). */
    internal fun commitStudy(before: List<ch.fasrv.fanotes.study.StudyAnnotation>, next: List<ch.fasrv.fanotes.study.StudyAnnotation>, from: ShownPage = shownPage) {
        if (!shows(from) && !(stillTheSame(from) && before == studyAnnotations.value)) return changeLeft(from) { it.withStudy(before, next) }
        if (open.value == null || next == before) return
        studyHistory.value = studyHistory.value.push(before)
        storeStudy(next)
    }

    fun undoStudy() {
        val result = studyHistory.value.undo(studyAnnotations.value) ?: return
        studyHistory.value = result.first
        storeStudy(result.second)
    }

    fun redoStudy() {
        val result = studyHistory.value.redo(studyAnnotations.value) ?: return
        studyHistory.value = result.first
        storeStudy(result.second)
    }

    /** The note on the page, as the place for a picture that is still being picked, taken or cut out. */
    internal fun studyTargetHere(page: Int): StudyTarget? = open.value?.let { StudyTarget(graph.vaultId, it.path, page) }

    internal val studyPhotos by lazy { StudyPhotos(File(getApplication<Application>().filesDir, "study-camera")) }

    /** Why [image] does not fit beside [list], or null. */
    private fun studyImageRefusal(list: List<ch.fasrv.fanotes.study.StudyAnnotation>, image: ch.fasrv.fanotes.study.StudyImage): String? {
        val used = ch.fasrv.fanotes.study.annotationImageChars(list)
        return when {
            list.any { it.id == image.id } -> null
            list.count { it is ch.fasrv.fanotes.study.StudyImage } >= ch.fasrv.fanotes.study.ANNOTATION_IMAGE_LIMIT -> "Maximal 12 Bilder pro Notiz."
            !ch.fasrv.fanotes.study.imageFitsBudget(used, image.src.length) ->
                ch.fasrv.fanotes.study.imageBudgetMessage(used, ch.fasrv.fanotes.desk.ChromeText.ui(ch.fasrv.fanotes.study.IMAGE_BUDGET_TEMPLATE))
            ch.fasrv.fanotes.study.addItem(list, image) == list -> "Das Bild konnte nicht gespeichert werden."
            else -> null
        }
    }

    private class StudyImageRefused(message: String) : Exception(message)

    /**
     * Stores a picture (already downscaled to a data URL) in the note it was made for, open or not. Only when that note is gone
     * or cannot be written does it become a note of its own. [lasting]: nobody else has this picture (a photo), so a full note
     * counts like that too. While another folder is open than the note's, nothing is written anywhere: that folder may belong
     * to another account. True when the picture is in a file or in the open note.
     */
    private suspend fun storeStudyImage(target: StudyTarget, payload: StudyImagePayload, title: String, at: ch.fasrv.fanotes.study.CropPlacement? = null, id: String? = null, lasting: Boolean = false): Boolean {
        val image = ch.fasrv.fanotes.study.StudyImage(
            id ?: ch.fasrv.fanotes.study.newAnnotationId(), target.page, at?.x ?: 0.06, at?.y ?: 0.06, at?.w ?: 0.4, payload.aspect, 1.0, false, payload.dataUrl, title.take(80),
        )
        val home = graph.boundVault()
        if (target.vault != home.id) {
            message.value = if (lasting) PHOTO_WAITS_NOTICE else "Das Bild wurde nicht eingefügt, weil inzwischen ein anderer Ordner geöffnet ist."
            return false
        }
        try {
            if (addToShownNote(target.note, image)) {
                message.value = "Bild eingefügt. Zum Nachzeichnen die Deckkraft senken und sperren."
                return true
            }
            val hold = graph.noteGate.hold(editorFiles(target.note))
            val path = try {
                withContext(Dispatchers.IO) {
                    hold.take()
                    val path = graph.noteGate.placeOf(home.io, target.note) ?: throw ch.fasrv.fanotes.vault.ShownEntryGone()
                    val note = home.store.readNote(path)
                    val before = ch.fasrv.fanotes.study.readStudyAnnotations(note.payload)
                    studyImageRefusal(before, image)?.let { throw StudyImageRefused(it) }
                    if (before.none { it.id == image.id }) {
                        val payloadWith = ch.fasrv.fanotes.study.writeStudyAnnotations(note.payload, ch.fasrv.fanotes.study.addItem(before, image))
                        home.store.save(note.copy(payload = payloadWith), note.document, note.markdown, guardDisk = true)
                        if (home.id != graph.vaultId) home.pack()
                    }
                    path
                }
            } finally {
                hold.release()
            }
            graph.engine.notifyLocalChange()
            message.value = "Das Bild ist in „${ch.fasrv.fanotes.vault.titleOf(path)}“ eingefügt."
            if (home.id == graph.vaultId) remoteFilesApplied(listOf(path), emptyList())
            return true
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: StudyImageRefused) {
            if (!lasting) {
                message.value = error.message
                return false
            }
        } catch (_: Exception) {
            // The note is gone, or it cannot be read or written.
        }
        val bytes = android.util.Base64.decode(payload.dataUrl.substringAfter(','), android.util.Base64.DEFAULT)
        return pictureAsNote(home, title, bytes, if (payload.dataUrl.startsWith("data:image/png")) "image/png" else "image/jpeg", lasting)
    }

    private suspend fun pictureAsNote(home: AppGraph.BoundVault, title: String, bytes: ByteArray, mime: String, lasting: Boolean): Boolean {
        return try {
            val name = title.ifBlank { "Bild" } + if (mime == "image/png") ".png" else ".jpg"
            val folder = if (home.id == graph.vaultId) defaultCreateFolder() else ""
            val path = withContext(Dispatchers.IO) {
                home.store.importUniqueImageWorksheet(folder, name, bytes, mime).also { if (home.id != graph.vaultId) home.pack() }
            }
            refreshTree()
            graph.engine.notifyLocalChange()
            message.value = "Das Bild liegt in der neuen Notiz „${ch.fasrv.fanotes.vault.titleOf(path)}“, weil es nicht in seine Notiz geschrieben werden konnte."
            true
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (error: Exception) {
            message.value = if (lasting) "Das Foto konnte nicht gespeichert werden. Es wird beim nächsten Start noch einmal versucht." else "Das Bild konnte nicht gespeichert werden."
            false
        }
    }

    /** Puts [image] into the note [path] when a pane shows it. The note's own save writes it. */
    private fun addToShownNote(path: String, image: ch.fasrv.fanotes.study.StudyImage): Boolean {
        if (open.value?.path == path) {
            val before = studyAnnotations.value
            studyImageRefusal(before, image)?.let { throw StudyImageRefused(it) }
            commitStudy(before, ch.fasrv.fanotes.study.addItem(before, image))
            return true
        }
        val split = splitNote?.takeIf { it.path == path } ?: return false
        val before = ch.fasrv.fanotes.study.readStudyAnnotations(split.payload)
        studyImageRefusal(before, image)?.let { throw StudyImageRefused(it) }
        splitNote = split.copy(payload = ch.fasrv.fanotes.study.writeStudyAnnotations(split.payload, ch.fasrv.fanotes.study.addItem(before, image)))
        scheduleSplitSave()
        return true
    }

    /** Reads a picked image off the main thread, shrinks it to the note's budget and adds it to the note it was picked for. */
    private val STUDY_IMAGE_INPUT_MAX_BYTES = 40 * 1024 * 1024
    private val IMPORT_MAX_BYTES = 160 * 1024 * 1024

    private suspend fun readStudyImage(uri: Uri): StudyImagePayload? {
        val resolver = getApplication<Application>().contentResolver
        var tooLarge = false
        val payload = withContext(Dispatchers.IO) {
            try {
                val bytes = readUriCapped(uri, STUDY_IMAGE_INPUT_MAX_BYTES) ?: return@withContext null
                StudyImageImport.encode(bytes, resolver.getType(uri).orEmpty())
            } catch (_: StudyImageTooLarge) {
                tooLarge = true
                null
            } catch (_: OutOfMemoryError) {
                tooLarge = true
                null
            } catch (_: Exception) {
                null
            }
        }
        if (payload == null) message.value = if (tooLarge) "Das Bild ist zu gross." else "Das Bild konnte nicht gelesen werden. Wähle eine andere Bilddatei."
        return payload
    }

    internal fun importStudyImage(uri: Uri, target: StudyTarget) {
        viewModelScope.launch {
            val payload = readStudyImage(uri) ?: return@launch
            storeStudyImage(target, payload, uri.lastPathSegment?.substringAfterLast('/')?.substringBeforeLast('.').orEmpty())
        }
    }

    /** The camera wrote [file]. It stays until the photo is in a note's file: only this app has it. */
    internal fun importStudyPhoto(file: File) {
        viewModelScope.launch { photoMutex.withLock { storeStudyPhoto(withContext(Dispatchers.IO) { studyPhotos.taken(file) }) } }
    }

    /** One at a time: after an ended app the start and the camera's answer can both have the same photo. */
    private val photoMutex = Mutex()

    /** Photos that could not be stored earlier, those of the open folder only. The others wait for theirs. */
    internal fun storeWaitingPhotos() {
        viewModelScope.launch {
            photoMutex.withLock {
                for (photo in withContext(Dispatchers.IO) { studyPhotos.waiting() }) if (photo.target.vault == graph.vaultId) storeStudyPhoto(photo)
            }
        }
    }

    private suspend fun storeStudyPhoto(photo: StudyPhotos.Photo?) {
        if (photo == null) {
            message.value = "Das Bild konnte nicht gelesen werden. Wähle eine andere Bilddatei."
            return
        }
        val home = graph.boundVault()
        if (photo.target.vault != home.id) {
            message.value = PHOTO_WAITS_NOTICE
            return
        }
        val payload = readStudyImage(Uri.fromFile(photo.file))
        if (payload == null) {
            // Too large for a note's page, or no picture this app can read: the file itself becomes the note.
            val bytes = withContext(Dispatchers.IO) { runCatching { photo.file.readBytes() }.getOrNull() } ?: return
            if (bytes.isEmpty() || pictureAsNote(home, "Foto", bytes, "image/jpeg", lasting = true)) withContext(Dispatchers.IO) { studyPhotos.drop(photo.file) }
            return
        }
        if (!storeStudyImage(photo.target, payload, "Foto", id = photo.id, lasting = true)) return
        try {
            if (open.value?.path == photo.target.note) saveNow()
            if (splitNote?.path == photo.target.note) flushSplitNow()
        } catch (error: kotlinx.coroutines.CancellationException) {
            throw error
        } catch (_: Exception) {
            // The note tries again; should the app end before that, the next start finds the photo here.
            return
        }
        withContext(Dispatchers.IO) { studyPhotos.drop(photo.file) }
    }

    /**
     * "PDF-Ausschnitt": renders [crop] of PDF page [page] (1-based) straight from the PDF at a
     * higher resolution than the on-screen backdrop and stores it as a reference image beside the cut-out.
     */
    fun cropStudyPdfRegion(page: Int, crop: ch.fasrv.fanotes.study.SRect) {
        val note = open.value ?: return
        if (note.kind != NoteKind.PDF) return
        val target = StudyTarget(graph.vaultId, note.path, page)
        viewModelScope.launch {
            var tooLarge = false
            val payload = withContext(Dispatchers.IO) {
                try { renderPdfCrop(note, page, crop) } catch (_: StudyImageTooLarge) { tooLarge = true; null } catch (_: OutOfMemoryError) { tooLarge = true; null } catch (_: Exception) { null }
            }
            if (payload == null) {
                message.value = if (tooLarge) "Der Ausschnitt ist zu gross. Wähle einen kleineren Bereich." else "Der Ausschnitt konnte nicht erstellt werden. Wähle einen kleineren Bereich."
                return@launch
            }
            storeStudyImage(target, payload, "Abb. S. $page", ch.fasrv.fanotes.study.cropPlacement(crop))
        }
    }

    private fun renderPdfCrop(note: OpenNote, pageNumber: Int, crop: ch.fasrv.fanotes.study.SRect): StudyImagePayload? {
        val bytes = notePdfBytes(note.path) ?: return null
        val file = File.createTempFile("fanotes-pdf-crop", ".pdf")
        try {
            file.writeBytes(bytes)
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                openNotePdf(descriptor).use { renderer ->
                    if (renderer.pageCount == 0) return null
                    renderer.openPage((pageNumber - 1).coerceIn(0, renderer.pageCount - 1)).use { page ->
                        val aspect = page.height.toDouble() / page.width.coerceAtLeast(1)
                        val (w, h) = ch.fasrv.fanotes.study.cropRenderSize(crop, aspect)
                        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                        try {
                        bitmap.eraseColor(android.graphics.Color.WHITE)
                        val sx = w / ((crop.r - crop.l) * page.width).toFloat()
                        val sy = h / ((crop.b - crop.t) * page.height).toFloat()
                        val matrix = android.graphics.Matrix().apply {
                            setScale(sx, sy)
                            postTranslate(-(crop.l * page.width).toFloat() * sx, -(crop.t * page.height).toFloat() * sy)
                        }
                        page.render(bitmap, null, matrix, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        val out = java.io.ByteArrayOutputStream()
                        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                        // Same budget and PNG rules as a picked image (long edge 1400, shrinks to fit).
                        return StudyImageImport.encode(out.toByteArray(), "image/png")
                        } finally {
                            bitmap.recycle()
                        }
                    }
                }
            }
        } finally {
            file.delete()
        }
    }

    fun cancelTextFieldPlacement() {
        if (!textFieldPlacing.value) return
        textFieldPlacing.value = false
        placeTextFieldRequest.value += 1
    }

    fun requestClearLink() {
        linkPlacing.value = false
        linkSelected.value = false
        clearLinkRequest.value += 1
    }

    /** The AI dialog covers the current screen and leaves that screen in place. */
    fun openAi() {
        if (aiEditor != null && aiActions.hasProvider && open.value != null && destination.value == ch.fasrv.fanotes.desk.destinationUnderOverlay(destination.value)) {
            paletteOpen.value = false
            aiActions.openWhole()
            if (aiActions.ui.value != null) return
        }
        destination.value = ch.fasrv.fanotes.desk.destinationUnderOverlay(destination.value)
        paletteOpen.value = false
        aiOpen.value = true
    }

    /** The palette's "select an area": the frame on the open page. Without a page or a provider the AI screen opens instead. */
    private fun startAiArea() {
        val select = selectAiArea
        if (select == null || !aiActions.hasProvider || open.value == null) return openAi()
        destination.value = ch.fasrv.fanotes.desk.destinationUnderOverlay(destination.value)
        paletteOpen.value = false
        aiActions.close()
        select()
    }

    /** Provider, key and model of the AI, whatever is open. */
    fun openAiSettings() {
        destination.value = ch.fasrv.fanotes.desk.destinationUnderOverlay(destination.value)
        paletteOpen.value = false
        aiOpen.value = true
    }

    fun closeAi() {
        aiOpen.value = false
    }

    /** The settings dialog covers the current screen and leaves that screen in place. */
    fun openSettings(section: String? = null) {
        settingsSection.value = ch.fasrv.fanotes.desk.settingsSectionToOpen(section)
        settingsSectionRequest.value += 1
        destination.value = ch.fasrv.fanotes.desk.destinationUnderOverlay(destination.value)
        settingsOpen.value = true
    }

    fun closeSettings() {
        settingsOpen.value = false
    }

    /** Counts the requests to type into the vault search; the search panel then takes the focus. */
    val searchFocus = MutableStateFlow(0)

    fun showDestination(id: String) {
        if (id == "history") {
            openHistory()
            return
        }
        if (id == "ai") {
            openAi()
            return
        }
        if (id == "settings") {
            openSettings()
            return
        }
        if (id != destination.value && message.value != null &&
            !ch.fasrv.fanotes.desk.toastSurvivesNavigation(android.os.SystemClock.elapsedRealtime() - messageSetAt)
        ) {
            message.value = null
        }
        destination.value = id
        // Another screen or the search takes the keys: the open text box is finished, or it would go on taking them.
        if (id != "notes") focusNoteTextField(null)
        when (id) {
            "tasks" -> loadHomework()
            "calendar" -> loadCalendar()
            "overview", "books" -> loadVaultMeta()
            "study" -> loadStudy()
            "search" -> {
                searchFocus.value += 1
                graph.docIndex.refresh()
            }
        }
    }

    fun openHistory() {
        if (open.value == null) {
            message.value = "Öffne zuerst eine Notiz."
            return
        }
        historyOpen.value = true
        refreshNoteHistory()
    }

    fun closeHistory() {
        historyOpen.value = false
    }

    fun rememberTab(path: String) {
        if (path in openTabs.value) return
        val (tabs, pins) = ch.fasrv.fanotes.desk.addTabEvicting(openTabs.value, pinnedTabs.value, path)
        pinnedTabs.value = pins
        openTabs.value = tabs
    }

    /** Point the trail at the target before opening, so the visit records nothing new. */
    fun navigateHistory(direction: Int) {
        if (direction != -1 && direction != 1) return
        val known = (flatNotes().map { it.path } + openTabs.value).toSet()
        val before = noteTrail.value
        val step = stepNoteHistory(before, direction) { it in known }
        val path = step.path ?: return
        if (path == open.value?.path) return
        noteTrail.value = step.history
        openPath(path, fromHistory = before)
        destination.value = "notes"
    }

    fun closeTab(path: String) = closeTabSet(listOf(path))

    /**
     * Closes several tabs at once. The note to show afterwards comes from the remaining tabs before anything is
     * opened, and the open note is always saved first, so no edit is lost and no closing tab is reopened.
     */
    private fun closeTabSet(paths: List<String>) {
        if (paths.isEmpty()) return
        var closed = closedTabs.value
        paths.forEach { closed = rememberClosedTab(closed, it) }
        closedTabs.value = closed
        val closing = paths.toSet()
        val plan = planTabClose(openTabs.value, shownPath(), closing)
        openTabs.value = plan.remaining
        pinnedTabs.value = pinnedTabs.value - closing
        // The split lets go of the note completely (its edit is written first), not only of its path (A-84).
        if (splitPath.value in closing) closeSplit()
        if (plan.openClosed) {
            val closedOpen = shownPath()
            val next = plan.nextOpen
            if (next != null) openPath(next)
            else viewModelScope.launch {
                val saved = try {
                    saveToLeave()
                    !dirty
                } catch (error: kotlinx.coroutines.CancellationException) {
                    throw error
                } catch (error: Exception) {
                    false
                }
                if (shownPath() != closedOpen) return@launch
                if (!saved) {
                    // The edits could not be written: keep the note open instead of dropping them.
                    if (closedOpen != null) rememberTab(closedOpen)
                    message.value = "Die Notiz konnte nicht gespeichert werden."
                    persistWorkspace()
                    return@launch
                }
                turnPage()
                open.value = null
                unloaded.value = null
                keptAway = null
                markdown.value = ""
                foldedHeadings.value = emptySet()
                session.replace(newInkDocument("Note", "dots", isoNow()))
                persistWorkspace()
            }
        }
        persistWorkspace()
    }

    fun closeTabs(scope: String, anchor: String? = open.value?.path) {
        // "all" needs no anchor: every tab that is not pinned goes, and the closed set can be reopened one by one.
        val path = anchor?.takeIf { it in openTabs.value } ?: (if (scope == "all") openTabs.value.firstOrNull() else null) ?: return
        if (path !in openTabs.value) return
        val tabs = openTabs.value.map { DeskTab(it, it in pinnedTabs.value) }
        closeTabSet(tabsToClose(tabs, path, scope))
    }

    fun moveOpenTab(from: String, to: String?, side: String) {
        val current = openTabs.value.map { DeskTab(it, it in pinnedTabs.value) }
        val next = moveTab(current, from, to, side)
        if (next.map { it.path } == openTabs.value) return
        openTabs.value = next.map { it.path }
        pinnedTabs.value = next.filter { it.pinned }.map { it.path }.toSet()
        persistWorkspace()
    }

    fun selectedFolderVault(): Boolean = graph.vault is SafVault

    fun revealInFolder(path: String): android.net.Uri? = (graph.vault as? SafVault)?.documentUri(path)

    fun reopenClosedTab() {
        val existing = flatNotes().map { it.path }.toSet()
        val stack = closedTabs.value.toMutableList()
        while (stack.isNotEmpty()) {
            val path = stack.removeAt(0)
            if (path in existing && path !in openTabs.value) {
                closedTabs.value = stack
                destination.value = "notes"
                openPath(path)
                return
            }
        }
        closedTabs.value = stack
        message.value = "Kein kürzlich geschlossener Tab."
    }

    fun togglePinTab(path: String? = open.value?.path) {
        if (path == null || path !in openTabs.value) return
        val next = togglePinnedTab(openTabs.value.map { DeskTab(it, it in pinnedTabs.value) }, path)
        openTabs.value = next.map { it.path }
        pinnedTabs.value = next.filter { it.pinned }.map { it.path }.toSet()
        persistWorkspace()
    }

    fun closeCurrentTab() {
        val path = open.value?.path ?: return
        if (path in pinnedTabs.value) {
            message.value = "Diese Notiz ist angeheftet. Löse sie zuerst über das Tab-Menü."
            return
        }
        closeTab(path)
    }

    fun openTabByDigit(digit: Int) {
        if (digit !in 1..9) return
        val path = openTabs.value.getOrNull(digit - 1) ?: return
        openPath(path)
        destination.value = "notes"
    }

    fun saveFromShortcut() {
        viewModelScope.launch {
            try {
                saveNow()
                finishSheetEdits()
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Speichern fehlgeschlagen.")
            }
        }
    }

    fun togglePen() {
        showText.value = !showText.value
    }

    fun toggleFocusMode() {
        val on = deskSettings.value["focus"] == "on"
        updateDesk("focus", if (on) "off" else "on")
    }

    fun cycleTabs(direction: Int) {
        val tabs = openTabs.value
        if (tabs.size < 2) return
        val index = tabs.indexOf(open.value?.path).coerceAtLeast(0)
        val next = (index + direction + tabs.size) % tabs.size
        openPath(tabs[next])
        destination.value = "notes"
    }

    /** Orientation the split really has: the setting, or the screen's automatic choice while it is unset. */
    fun effectiveSplitRows(): Boolean = when (deskSettings.value["split-orientation"]) {
        "rows" -> true
        "columns" -> false
        else -> splitRowsAuto.value
    }

    fun toggleSplitOrientation() {
        val next = if (effectiveSplitRows()) "columns" else "rows"
        updateDesk("split-orientation", next)
    }

    fun setSplitRatio(ratio: Double) {
        updateDesk("split-ratio", ch.fasrv.fanotes.desk.clampSplitRatio(ratio).toString())
    }

    fun closeSplit() {
        if (!splitUnsaved.value && sheetWrites == 0) return letGoOfSplit()
        val path = splitPath.value
        viewModelScope.launch { if (leaveSplit() && splitPath.value == path) letGoOfSplit() }
    }

    private fun letGoOfSplit() {
        splitGeneration += 1
        graph.busy.clear(SPLIT_BUSY_OWNER)
        splitSaveJob?.cancel()
        splitSaveGeneration += 1
        turnSplit()
        splitPath.value = null
        splitNote = null
        splitUnloaded.value = null
        splitMarkdown.value = ""
        splitFolded.value = emptySet()
        splitUnsaved.value = false
        refreshSplitBackdrop(null)
        persistWorkspace()
    }

    /** The split note becomes the only open note. The previous main note stays in the tabs. */
    fun promoteSplit() {
        val path = splitPath.value ?: return
        viewModelScope.launch {
            // The main pane reads the note only after the split's edit is on disk (A-13).
            try {
                flushSplitNow()
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, SAVE_FAILED_NOTICE)
                return@launch
            }
            if (splitPath.value != path) return@launch
            splitGeneration += 1
            turnSplit()
            splitPath.value = null
            splitNote = null
            splitMarkdown.value = ""
            splitFolded.value = emptySet()
            splitUnsaved.value = false
            graph.busy.clear(SPLIT_BUSY_OWNER)
            refreshSplitBackdrop(null)
            openPath(path, force = true)
        }
    }

    fun rankNotes(query: String, limit: Int = 8): List<SwitcherNote> {
        val recent = noteTrail.value.entries.asReversed()
        return rankSwitcherNotes(flatNotes().map { it.path }, query, recent, limit)
    }

    private fun moveReferences(from: String, to: String) {
        noteTrail.value = remapNoteHistory(noteTrail.value, from, to)
        val pinned = pinnedTabs.value.map { remapPath(it, from, to) ?: it }.toSet()
        val tabs = openTabs.value.map { remapPath(it, from, to) ?: it }
        pinnedTabs.value = pinned
        openTabs.value = sortPinnedFirst(tabs.map { DeskTab(it, it in pinned) }).map { it.path }
        closedTabs.value = closedTabs.value.map { remapPath(it, from, to) ?: it }
        val folders = remapExpandedFolders(expandedFolders.value, from, to)
        if (folders != expandedFolders.value) {
            expandedFolders.value = folders
            persistExpandedFolders()
        }
        tagIndex.value = tagIndex.value.mapKeys { (path, _) -> remapPath(path, from, to) ?: path }
        remapPaperCameras(from, to)
        deskSettings.value["last-open"]?.let { saved -> remapPath(saved, from, to)?.let { updateDesk("last-open", it) } }
        val current = shownPath()
        if (current != null) {
            val moved = remapPath(current, from, to)
            if (moved != null) openPath(moved, force = true, replacesChangedFile = true)
        }
        splitPath.value?.let { split ->
            remapPath(split, from, to)?.let { moved -> if (moved != split) loadSplit(moved) }
        }
        if (remapFolderColors(folderColors.value, from, to) != folderColors.value) {
            viewModelScope.launch {
                changeFolderColors { remapFolderColors(it, from, to) }
                graph.engine.notifyLocalChange()
            }
        }
        persistWorkspace()
    }

    /**
     * Brings back the remembered tabs and opens the active one. With [yieldToUser] (the start) and a note the user
     * opened meanwhile, the remembered tabs are only added beside the user's: nothing is opened, nothing takes focus.
     */
    private fun restoreWorkspace(yieldToUser: Boolean = false): Boolean {
        val memory = graph.readWorkspace(graph.vaultId)?.let(::parseWorkspaceMemory) ?: return false
        val exists = flatNotes().map { it.path }.toSet()
        val pruned = pruneWorkspaceMemory(memory, exists::contains)
        if (pruned.tabs.isEmpty()) return false
        if (yieldToUser && userOpenedNote) {
            val mine = openTabs.value
            pinnedTabs.value = pinnedTabs.value + pruned.pinned
            openTabs.value = sortPinnedFirst((pruned.tabs + mine.filter { it !in pruned.tabs }).map { DeskTab(it, it in pinnedTabs.value) }).map { it.path }
            persistWorkspace()
            return true
        }
        pinnedTabs.value = pruned.pinned.toSet()
        openTabs.value = sortPinnedFirst(pruned.tabs.map { DeskTab(it, it in pinnedTabs.value) }).map { it.path }
        closedTabs.value = emptyList()
        val active = pruned.active ?: pruned.tabs.first()
        // Seed the history with the other tabs so "Zurück" is usable right after a restart.
        noteTrail.value = ch.fasrv.fanotes.desk.restoredNoteTrail(openTabs.value, active)
        if (pruned.split != null) {
            splitTurn += 1
            splitPath.value = pruned.split
        }
        openPath(active, force = true, restoring = true)
        pruned.split?.let { loadSplit(it) }
        return true
    }

    private fun adoptWorkspace() {
        expandedFolders.value = parseExpandedFolders(graph.readExpandedFolders(graph.vaultId))
        noteTrail.value = NoteTrail()
        closedTabs.value = emptyList()
        open.value = null
        unloaded.value = null
        splitPath.value = null
        if (!restoreWorkspace()) {
            openTabs.value = emptyList()
            pinnedTabs.value = emptySet()
            splitPath.value = null
            openRestoredNote()
        }
    }

    private fun openRestoredNote(yieldToUser: Boolean = false) {
        if (yieldToUser && userOpenedNote) return
        val paths = collectNotePaths(tree.value)
        val chosen = chooseRestoredNote(deskSettings.value["last-open"], paths, paths.firstOrNull())
        if (chosen != null) openPath(chosen, force = true, restoring = true)
    }

    private fun rememberLastOpen(path: String) {
        if (path.isEmpty() || deskSettings.value["last-open"] == path) return
        updateDesk("last-open", path)
    }

    /** Narrow windows: open or close the sidebar drawer without touching the pinned-sidebar preference. */
    fun setDrawerOpen(open: Boolean) {
        showList.value = open
    }

    fun setSidebarOpen(open: Boolean) {
        sidebarOpen.value = open
        showList.value = open
    }

    fun toggleInspector() {
        val next = !inspectorOpen.value
        inspectorOpen.value = next
        if (next && deskSettings.value["outline"] == "off") updateDesk("outline", "on")
    }

    fun toggleFolder(path: String) {
        val next = toggleExpandedFolder(expandedFolders.value, path)
        if (next == expandedFolders.value) return
        expandedFolders.value = next
        persistExpandedFolders()
    }

    fun setFolderExpanded(path: String, open: Boolean) {
        val next = toggleExpandedFolder(expandedFolders.value, path, forceOpen = open)
        if (next == expandedFolders.value) return
        expandedFolders.value = next
        persistExpandedFolders()
    }

    private fun revealFolders(path: String) {
        val next = revealExpandedFolders(expandedFolders.value, path)
        if (next == expandedFolders.value) return
        expandedFolders.value = next
        persistExpandedFolders()
    }

    private fun persistExpandedFolders() {
        graph.writeExpandedFolders(graph.vaultId, expandedFoldersJson(expandedFolders.value))
    }

    private fun persistWorkspace() {
        // The tabs are still those of the folder before: what this one had open is read first.
        if (adoptingFolder) return
        val tabs = openTabs.value
        val active = shownPath()?.takeIf { it in tabs }
        val memory = WorkspaceMemory(
            tabs = tabs,
            pinned = tabs.filter { it in pinnedTabs.value },
            active = active,
            split = splitPath.value?.takeIf { it in tabs && it != active },
        )
        graph.writeWorkspace(graph.vaultId, workspaceMemoryJson(memory))
    }

    fun openSearchHit(hit: SearchHit) {
        reveal = hit.anchorY?.let { hit.path to it }
        openPath(hit.path)
        destination.value = "notes"
    }

    fun takeReveal(path: String): Double? {
        val pending = reveal ?: return null
        if (pending.first != path) return null
        reveal = null
        return pending.second
    }

    fun snapshotNote() {
        val note = open.value ?: return
        val list = createNoteBackup(parseNoteBackups(note.payload.array("noteBackups")), note.path, stripFamdPayload(markdown.value))
        val payload = (note.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
        payload.put("noteBackups", noteBackupsJson(list))
        open.value = note.copy(payload = payload)
        noteChanged()
        message.value = "Sicherung angelegt."
    }

    fun restoreNoteBackup(id: String) {
        val note = open.value ?: return
        val (list, content) = ch.fasrv.fanotes.desk.restoreNoteBackupKeepingCurrent(
            parseNoteBackups(note.payload.array("noteBackups")), id, note.path, stripFamdPayload(markdown.value),
        ) ?: return
        if (ch.fasrv.fanotes.desk.noteBackupRestoreTruncates(content, stripFamdPayload(markdown.value))) {
            message.value = "Die Sicherung ist gekürzt und würde das Ende der Notiz abschneiden. Sie wurde nicht wiederhergestellt."
            return
        }
        val payload = (note.payload.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj)
        payload.put("noteBackups", noteBackupsJson(list))
        open.value = note.copy(payload = payload)
        updateMarkdown(content)
        message.value = "Sicherung wiederhergestellt."
        destination.value = "notes"
    }

    private var searchJob: Job? = null

    /** Looks the query up in the local document index (see `DocIndexService`); the vault is not read per keystroke. */
    fun searchVaultText(query: String) {
        searchQuery.value = query
        searchJob?.cancel()
        if (query.isBlank()) {
            searchHits.value = emptyList()
            searchHitsFor.value = query
            return
        }
        searchJob = viewModelScope.launch {
            kotlinx.coroutines.delay(120)
            searchHits.value = withContext(Dispatchers.Default) {
                val job = kotlinx.coroutines.currentCoroutineContext()[Job]
                graph.docIndex.search(query) { job?.isActive == false }
            }
            searchHitsFor.value = query
        }
    }

    // -- Work package 6: search index, sharing, reminders, conflict previews --------------------

    val docIndexStatus get() = graph.docIndex.status
    fun refreshDocIndex() = graph.docIndex.refresh()
    val shares get() = graph.shares
    val reminders get() = graph.reminders

    /** The two versions of a conflicting file, decoded for the conflict screen. */
    data class ConflictVersions(
        val copyPath: String,
        val remote: ch.fasrv.fanotes.sync.ConflictPreview,
        val local: ch.fasrv.fanotes.sync.ConflictPreview,
    )

    val conflictVersions = MutableStateFlow<ConflictVersions?>(null)
    private var conflictJob: Job? = null

    fun loadConflictVersions(conflict: SyncConflict) {
        conflictJob?.cancel()
        if (conflictVersions.value?.copyPath != conflict.copyPath) conflictVersions.value = null
        conflictJob = viewModelScope.launch {
            conflictVersions.value = withContext(Dispatchers.IO) {
                fun version(path: String) = runCatching {
                    ch.fasrv.fanotes.sync.previewOfVersion(listOf(ch.fasrv.fanotes.sync.ConflictFileBytes(path, graph.vault.read(path))))
                }.getOrDefault(ch.fasrv.fanotes.sync.ConflictPreview.Damaged(0))
                ConflictVersions(conflict.copyPath, version(conflict.path), version(conflict.copyPath))
            }
        }
    }

    /** The bytes of one side of a conflict, for the PDF page preview. */
    suspend fun conflictFileBytes(path: String): ByteArray? = withContext(Dispatchers.IO) { runCatching { graph.vault.read(path) }.getOrNull() }

    fun openHomeworkNote() {
        val home = graph.vaultId
        viewModelScope.launch {
            // Under the lock: no other folder is opened between the look and the write.
            managedNoteMutex.withLock {
                if (graph.vaultId != home) return@launch
                val existing = withContext(Dispatchers.IO) {
                    managedText(ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH)
                }
                if (!ch.fasrv.fanotes.desk.managedNoteAllowsReplace(existing, ::loadHomeworkMarkdown)) {
                    message.value = HOMEWORK_UNREADABLE
                    return@withLock
                }
                try {
                    // A note that is there holds every save already: opening it never writes the view's copy over it.
                    if (existing == null) persistSpecialNow(ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH, "Hausaufgaben", serializeHomeworkMarkdown(homework.value), read = null)
                } catch (error: kotlinx.coroutines.CancellationException) {
                    throw error
                } catch (error: Exception) {
                    message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, SAVE_FAILED_NOTICE)
                }
            }
            if (graph.vaultId != home) return@launch
            openPath(ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH)
            showDestination("notes")
        }
    }

    fun loadHomework() {
        viewModelScope.launch {
            // Under the lock of the saves: what was read is shown before the next save, or read after it.
            managedNoteMutex.withLock {
                if (!saveWaiting(homeworkCopy)) return@launch
                val text = withContext(Dispatchers.IO) {
                    managedText(ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH)
                }
                if (text != null && loadHomeworkMarkdown(text) is NoteMarkdownLoad.Unreadable) {
                    message.value = HOMEWORK_UNREADABLE
                    return@launch
                }
                homework.value = parseHomeworkMarkdown(text.orEmpty())
                homeworkCopy.base = text
                homeworkCopy.epoch += 1
            }
        }
    }

    fun addHomework(
        title: String,
        subject: String,
        due: String,
        kind: String,
        dueTime: String = "",
        notes: String = "",
        priority: String = "normal",
    ) {
        val draft = ch.fasrv.fanotes.desk.prepareHomeworkDraft(title, notes, subject, due, dueTime, kind, priority) ?: return
        val now = isoNow()
        val task = HomeworkTask(
            java.util.UUID.randomUUID().toString(),
            draft.title,
            notes = draft.notes,
            subject = draft.subject,
            dueDate = draft.dueDate,
            dueTime = draft.dueTime,
            kind = draft.kind,
            priority = draft.priority,
            createdAt = now,
            updatedAt = now,
        )
        val next = homework.value.copy(tasks = listOf(task) + homework.value.tasks)
        homework.value = next
        persistHomeworkNote(serializeHomeworkMarkdown(next))
        publishHomeworkCalendar(next)
    }

    fun toggleHomework(id: String) {
        val next = homework.value.copy(tasks = homework.value.tasks.map { if (it.id == id) it.copy(done = !it.done, updatedAt = ch.fasrv.fanotes.desk.homeworkStamp(homework.value, id)) else it })
        homework.value = next
        persistHomeworkNote(serializeHomeworkMarkdown(next))
        publishHomeworkCalendar(next)
    }

    fun updateHomework(id: String, title: String, subject: String, due: String, kind: String, dueTime: String, notes: String, priority: String) {
        val draft = ch.fasrv.fanotes.desk.prepareHomeworkDraft(title, notes, subject, due, dueTime, kind, priority) ?: return
        val current = homework.value
        val task = current.tasks.find { it.id == id } ?: run {
            addHomework(title, subject, due, kind, dueTime, notes, priority)
            message.value = TASK_ANEW_NOTICE
            return
        }
        val was = editedTask(id)?.was ?: task
        val changed = withTypedChange(
            was,
            was.copy(
                title = draft.title, notes = draft.notes, subject = draft.subject, dueDate = draft.dueDate, dueTime = draft.dueTime,
                kind = draft.kind, priority = draft.priority,
            ),
            task,
        )
        if (changed == task) return
        saveHomework(current.copy(tasks = current.tasks.map { if (it.id == id) changed.copy(updatedAt = ch.fasrv.fanotes.desk.homeworkStamp(current, id)) else it }))
    }

    private fun saveHomework(next: HomeworkDocument) {
        homework.value = next
        persistHomeworkNote(serializeHomeworkMarkdown(next))
        publishHomeworkCalendar(next)
    }

    private fun offerTaskBack(task: HomeworkTask) = offerUndo("Aufgabe gelöscht.") { saveHomework(withTaskBack(homework.value, task)) }

    fun removeHomework(id: String) {
        val task = homework.value.tasks.find { it.id == id }
        // With a tombstone, as on the desktop: a merge with another device's list does not bring the task back.
        val next = ch.fasrv.fanotes.desk.deleteHomeworkTask(homework.value, id) ?: return
        saveHomework(next)
        task?.let(::offerTaskBack)
    }

    // A task gesture changes the calendar before its task write queues a calendar save.
    private var calendarEditVersion = 0L

    fun loadCalendar() {
        val version = calendarEditVersion
        viewModelScope.launch {
            // As in [loadHomework].
            managedNoteMutex.withLock {
                if (!saveWaiting(calendarCopy)) return@launch
                val raw = withContext(Dispatchers.IO) {
                    managedText(ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH)
                }
                if (raw != null && loadCalendarMarkdown(raw) is NoteMarkdownLoad.Unreadable) {
                    message.value = CALENDAR_UNREADABLE
                    return@launch
                }
                val loaded = withContext(Dispatchers.IO) { calendarWithHomework() }
                // Edits appear immediately, even while their saves wait for this lock. Publishing the
                // old file now would make the next gesture start from the event before the edit.
                if (calendarEditVersion != version) {
                    loadCalendar()
                    return@launch
                }
                calendar.value = loaded.second
                calendarCopy.base = loaded.third
                calendarCopy.epoch += 1
                if (loaded.first != loaded.second) writeManaged(calendarSave(serializeCalendarMarkdown(loaded.second), loaded.third, -1, derived = true))
            }
        }
    }

    fun importCalendarIcs(text: String) {
        val vault = graph.vaultId
        viewModelScope.launch {
            // One step under the lock: the calendar that was read is the one that is saved, in the folder it was meant for.
            managedNoteMutex.withLock {
                if (graph.vaultId != vault || !saveWaiting(calendarCopy)) {
                    message.value = SAVE_FAILED_NOTICE
                    return@launch
                }
                val raw = withContext(Dispatchers.IO) {
                    managedText(ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH)
                }
                if (raw != null && loadCalendarMarkdown(raw) is NoteMarkdownLoad.Unreadable) {
                    message.value = CALENDAR_UNREADABLE
                    return@launch
                }
                val fresh = withContext(Dispatchers.IO) { calendarWithHomework() }
                val current = fresh.second
                val calendarId = current.calendars.firstOrNull()?.id
                if (calendarId.isNullOrBlank()) {
                    message.value = "Kein Kalender vorhanden."
                    return@launch
                }
                val result = applyIcsImport(current, text, calendarId)
                if (result.added == 0 && result.updated == 0 && result.removed == 0) {
                    message.value = "Keine Termine in der ICS-Datei."
                    return@launch
                }
                if (calendarCopy.waiting != null) {
                    message.value = SAVE_FAILED_NOTICE
                    return@launch
                }
                calendar.value = result.document
                persistCalendarNote(serializeCalendarMarkdown(result.document), fresh.third, -1)
                val count = result.added + result.updated
                message.value = when {
                    count == 0 -> "Abgesagte Termine entfernt."
                    count == 1 -> "1 Termin importiert."
                    else -> "$count Termine importiert."
                }
            }
        }
    }

    fun calendarIcs(): String = exportIcs(calendar.value)

    /** Writes the calendar as `.ics` to [uri] off the main thread (the provider may be a slow network drive). */
    fun exportCalendarIcsTo(uri: Uri) {
        val bytes = calendarIcs().toByteArray(Charsets.UTF_8)
        viewModelScope.launch {
            val written = withContext(Dispatchers.IO) {
                runCatching {
                    getApplication<Application>().contentResolver.openOutputStream(uri, "wt")?.use { it.write(bytes) } != null
                }.getOrDefault(false)
            }
            if (!written) reportFileFailure()
        }
    }

    /** The calendar on disk, with the tasks applied, and the text it was read from. */
    private suspend fun calendarWithHomework(): Triple<ch.fasrv.fanotes.desk.CalendarDocument, ch.fasrv.fanotes.desk.CalendarDocument, String?> {
        val raw = managedText(ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH)
        val current = parseCalendarMarkdown(raw.orEmpty())
        val tasks = parseHomeworkMarkdown(managedText(ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH).orEmpty())
        return Triple(current, applyHomeworkToCalendar(current, tasks), raw)
    }

    private fun publishHomeworkCalendar(tasks: HomeworkDocument) {
        val vault = graph.vaultId
        viewModelScope.launch {
            // One step under the lock, and never into the calendar of another folder.
            managedNoteMutex.withLock {
                // Without this task for now: the next load of the calendar adds it.
                if (graph.vaultId != vault || !saveWaiting(calendarCopy)) return@launch
                val raw = withContext(Dispatchers.IO) {
                    managedText(ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH)
                }
                if (raw != null && loadCalendarMarkdown(raw) is NoteMarkdownLoad.Unreadable) {
                    message.value = CALENDAR_UNREADABLE
                    return@launch
                }
                val next = withContext(Dispatchers.IO) {
                    applyHomeworkToCalendar(parseCalendarMarkdown(raw.orEmpty()), tasks)
                }
                if (calendarCopy.waiting != null) return@launch
                calendar.value = next
                // Written in this same step: with a second task right after this one, both would otherwise start from the same
                // calendar, each with a task calendar of its own, and one of them would be dropped.
                writeManaged(calendarSave(serializeCalendarMarkdown(next), raw, -1, derived = true))
            }
        }
    }

    fun openTextHand() {
        graph.handwritingLearning.request()
        textHandOpen.value = true
    }

    fun closeTextHand() {
        textHandOpen.value = false
    }

    fun requestGlyphImport() {
        glyphImportRequests.tryEmit(Unit)
    }

    fun requestOneNoteImport() {
        oneNoteImportRequests.tryEmit(Unit)
    }

    fun requestAddonImport() {
        addonImportRequests.tryEmit(Unit)
    }

    fun importGlyphBytes(bytes: ByteArray) {
        viewModelScope.launch {
            val outcome = runCatching {
                val imported = withContext(Dispatchers.IO) { importGlyphArchive(bytes) }
                editGlyphLibrary { current ->
                    val kept = current.filter { old -> imported.samples.none { it.id == old.id } }
                    (kept + imported.samples).takeLast(4_000)
                }
                val skipped = if (imported.warnings.isEmpty()) "" else " ${imported.warnings.size} Einträge übersprungen."
                "${imported.samples.size} GlyphenWerk-Zeichen übernommen.$skipped"
            }
            outcome.onSuccess { notice ->
                message.value = notice
            }.onFailure { error ->
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Das Training konnte nicht gelesen werden.")
            }
        }
    }

    fun clearGlyphSamples() {
        viewModelScope.launch { editGlyphLibrary { emptyList() } }
        message.value = "Imported letter samples removed. Automatic learning from notes remains available."
    }

    fun insertHandwriting(result: HandwritingSynthesisResult) {
        if (result.strokes.isEmpty() || result.missingCharacters.isNotEmpty() || result.overflow || refusedOnUnloaded()) return
        val before = session.document
        if (!session.insertSynthesized(result, isoNow())) return
        val after = session.document
        if (before.sourceWidth != after.sourceWidth || before.sourceHeight != after.sourceHeight || before.originX != after.originX || before.originY != after.originY) {
            pageGrew(before.sourceWidth, before.sourceHeight, after.sourceWidth, after.sourceHeight, after.originX - before.originX, after.originY - before.originY)
        } else {
            noteChanged()
        }
        val personal = result.usedSampleIds.any { !it.startsWith("school-") }
        val kind = if (personal) "persönliche Handschrift" else "Schulschrift"
        val links = if (result.connectionCount > 0) " · ${result.connectionCount} Verbindungen" else ""
        message.value = "${result.glyphCount} Zeichen als $kind eingefügt$links."
        textHandOpen.value = false
    }

    fun convertOldNotes() {
        if (noteStandardBusy.value) return
        noteStandardBusy.value = true
        viewModelScope.launch {
            val openNote = open.value
            val skip = if (dirty && openNote != null) {
                if (openNote.path.endsWith(".famd", ignoreCase = true)) openNote.path else companionPath(openNote.path, ".famd")
            } else {
                null
            }
            val outcome = withContext(Dispatchers.IO) {
                var converted = 0
                var skipped = 0
                var failed = 0
                val touched = ArrayList<String>()
                for (entry in graph.vault.walkFiles()) {
                    if (!isConvertibleFamdPath(entry.path)) continue
                    if (entry.path == skip) {
                        skipped += 1
                        continue
                    }
                    try {
                        val bytes = graph.vault.read(entry.path) ?: run {
                            skipped += 1
                            continue
                        }
                        val result = convertFamdToCurrentStandard(bytes.decodeToString())
                        if (!result.converted) {
                            skipped += 1
                            continue
                        }
                        graph.vault.write(entry.path, result.source.encodeToByteArray())
                        converted += 1
                        touched += entry.path
                    } catch (_: Exception) {
                        failed += 1
                    }
                }
                if (touched.isNotEmpty()) graph.engine.notifyLocalChange()
                NoteStandardBatch(converted, skipped, failed) to touched
            }
            noteStandardBusy.value = false
            noteStandardStatus.value = outcome.first.summary()
            message.value = outcome.first.summary()
            val current = open.value?.path
            val famd = current?.let { path ->
                if (path.endsWith(".famd", ignoreCase = true)) path else companionPath(path, ".famd")
            }
            if (!dirty && current != null && famd != null && famd in outcome.second) openPath(current, force = true, replacesChangedFile = true)
        }
    }

    fun insertMath(expression: String) {
        val block = expression.trim()
        if (block.isEmpty()) return
        updateMarkdown(markdown.value.trimEnd() + "\n\n$$\n$block\n$$\n")
    }

    fun generateHomeworkAccess() {
        val channel = newHomeworkChannelId()
        val secret = newHomeworkSecret()
        val next = deskSettings.value + mapOf("homework-channel" to channel, "homework-secret" to secret, "homework-previous" to "")
        deskSettings.value = next
        graph.writeDesk(next)
    }

    fun publishHomework() {
        val channel = deskSettings.value["homework-channel"].orEmpty().trim()
        val secret = deskSettings.value["homework-secret"].orEmpty().trim()
        val previous = deskSettings.value["homework-previous"].orEmpty().trim()
        if (!homeworkChannelIdValid(channel)) {
            message.value = "Die Kanal-ID muss 32 Hex-Zeichen sein."
            return
        }
        if (!homeworkSecretReady(secret)) {
            message.value = "Das Geheimnis braucht mindestens 12 Zeichen."
            return
        }
        val authorization = previous.ifBlank { secret }
        val snapshot = homework.value
        val vault = graph.vaultId
        viewModelScope.launch {
            val remote = withContext(Dispatchers.IO) { fetchHomeworkTasks(channel, secret) }
            if (graph.vaultId != vault) {
                // The list on the screen is another folder's now.
                message.value = "Veröffentlichen fehlgeschlagen."
                return@launch
            }
            val source = if (remote != null && homework.value == snapshot) {
                mergeHomeworkFromRemote(snapshot, remote)
            } else {
                homework.value
            }
            if (source != homework.value) {
                homework.value = source
                persistHomeworkNote(serializeHomeworkMarkdown(source))
            }
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val body = homeworkPublishBody(true, secret, previous.ifBlank { null }, source.tasks)
                    val request = okhttp3.Request.Builder()
                        .url(homeworkPublishUrl(channel))
                        .header("Accept", "application/json")
                        .header("Content-Type", "application/json")
                        .header("X-FaNotes-Homework", "1")
                        .header("Authorization", "Bearer $authorization")
                        .put(body.toByteArray().toRequestBody("application/json".toMediaType()))
                        .build()
                    ch.fasrv.fanotes.net.httpsOnlyClient().newCall(request).execute().use { response ->
                        if (response.isSuccessful) "Hausaufgaben veröffentlicht." else "Veröffentlichen fehlgeschlagen (${response.code})."
                    }
                }.getOrElse { "Veröffentlichen fehlgeschlagen." }
            }
            message.value = result
            if (result == "Hausaufgaben veröffentlicht.") {
                val remembered = rememberPublishedHomeworkIds(source, source.tasks.map { it.id })
                if (graph.vaultId == vault && homework.value.tasks == source.tasks && remembered.publishedIds != homework.value.publishedIds) {
                    homework.value = remembered
                    persistHomeworkNote(serializeHomeworkMarkdown(remembered))
                }
                updateDesk("homework-previous", "")
            }
        }
    }

    private fun fetchHomeworkTasks(channel: String, secret: String): List<HomeworkTask>? = runCatching {
        val request = okhttp3.Request.Builder()
            .url(homeworkPublishUrl(channel))
            .header("Accept", "application/json")
            .header("X-FaNotes-Homework", "1")
            .header("Authorization", "Bearer $secret")
            .get()
            .build()
        ch.fasrv.fanotes.net.httpsOnlyClient().newCall(request).execute().use { response ->
            if (!response.isSuccessful) return null
            homeworkTasksFromApiJson(response.body?.string().orEmpty())
        }
    }.getOrNull()

    /** False: [time] is no time, and nothing was added (it used to become an entry for the whole day). */
    fun addCalendarEvent(title: String, day: String, calendarId: String, recurrence: String = "none", time: String = ""): Boolean {
        val typed = time.trim().let { if (Regex("""\d:\d{2}""").matches(it)) "0$it" else it }
        val clock = ch.fasrv.fanotes.desk.homeworkTimeValue(typed)?.takeIf { it.isNotEmpty() }
        if (clock == null && typed.isNotEmpty()) {
            message.value = "Uhrzeit als HH:MM eingeben."
            return false
        }
        val start = if (clock == null) day else "${day}T$clock"
        val end = if (clock == null) {
            day
        } else {
            val hour = clock.take(2).toInt().coerceIn(0, 23)
            val minute = clock.drop(3)
            val nextHour = (hour + 1).coerceAtMost(23).toString().padStart(2, '0')
            "${day}T$nextHour:$minute"
        }
        val event = CalendarEvent(
            java.util.UUID.randomUUID().toString(),
            calendarId,
            title.trim(),
            start,
            end,
            allDay = clock == null,
            recurrence = if (recurrence in setOf("daily", "weekly", "monthly", "yearly")) recurrence else "none",
        )
        saveCalendar(calendar.value.copy(events = calendar.value.events + event))
        return true
    }

    fun deleteCalendarEvent(eventId: String) {
        changeEvent(eventId, "Termin gelöscht.", "Serie gelöscht.") { ch.fasrv.fanotes.desk.deleteCalendarEvent(it, eventId) }
    }

    fun duplicateCalendarEvent(eventId: String) {
        saveCalendar(ch.fasrv.fanotes.desk.duplicateCalendarEvent(calendar.value, eventId))
    }

    fun shiftCalendarEvent(eventId: String, days: Long) {
        changeEvent(eventId, "Termin verschoben.", "Serie verschoben.") { ch.fasrv.fanotes.desk.shiftCalendarEvent(it, eventId, days) }
    }

    fun skipCalendarOccurrence(eventId: String, day: String) {
        val date = runCatching { java.time.LocalDate.parse(day) }.getOrNull() ?: return
        changeEvent(eventId, "Termin gelöscht.", "Termin gelöscht.") { ch.fasrv.fanotes.desk.skipCalendarOccurrence(it, eventId, date) }
    }

    fun createCalendarList(name: String) {
        saveCalendar(ch.fasrv.fanotes.desk.createCalendarList(calendar.value, name))
    }

    fun toggleCalendarVisible(id: String) {
        saveCalendar(ch.fasrv.fanotes.desk.toggleCalendarVisible(calendar.value, id))
    }

    fun renameCalendarList(id: String, name: String) {
        saveCalendar(ch.fasrv.fanotes.desk.renameCalendarList(calendar.value, id, name))
    }

    fun deleteCalendarList(id: String) {
        saveCalendar(ch.fasrv.fanotes.desk.deleteCalendarList(calendar.value, id))
    }

    /** [opened]: the event as the editor showed it first. The calendar may have been reloaded since. */
    fun saveCalendarOccurrence(key: String?, opened: CalendarEvent, edited: CalendarEvent) {
        saveCalendar(ch.fasrv.fanotes.desk.saveEditedOccurrence(calendar.value, key, opened, edited))
    }

    /** Look up the timed block again at drop time, including the original ends of overnight events. */
    private fun draggedOccurrence(key: String): ch.fasrv.fanotes.desk.LaidOutSpan? {
        val day = runCatching { java.time.LocalDate.parse(key.substringAfterLast('@')) }.getOrNull() ?: return null
        val current = calendar.value
        val event = current.events.find { it.id == key.substringBeforeLast('@') } ?: return null
        return ch.fasrv.fanotes.desk.timedDayLayout(current.copy(events = listOf(event)), day).find { it.key == key }
    }

    fun moveCalendarOccurrence(key: String, start: java.time.LocalDateTime) {
        val occurrence = draggedOccurrence(key) ?: return calendarEditRejected()
        if (start == occurrence.originStart) return
        saveCalendar(ch.fasrv.fanotes.desk.moveCalendarOccurrence(calendar.value, key, start))
    }

    fun resizeCalendarOccurrence(key: String, end: java.time.LocalDateTime) {
        val occurrence = draggedOccurrence(key) ?: return calendarEditRejected()
        if (end == occurrence.originEnd) return
        // The handle clamps to 15 minutes after the start it showed. A reload may have moved it later.
        if (!end.isAfter(occurrence.originStart)) return calendarEditRejected()
        saveCalendar(ch.fasrv.fanotes.desk.resizeCalendarOccurrence(calendar.value, key, end))
    }

    private fun calendarEditRejected() {
        message.value = "Der Termin konnte nicht geändert werden. Prüfe den aktuellen Kalender und versuche es erneut."
    }

    /** Changes one event; the notice about it brings the event back as it was, a series with all its days. */
    private fun changeEvent(eventId: String, notice: String, series: String, change: (ch.fasrv.fanotes.desk.CalendarDocument) -> ch.fasrv.fanotes.desk.CalendarDocument) {
        val event = calendar.value.events.find { it.id == eventId } ?: return calendarEditRejected()
        saveCalendar(change(calendar.value))
        // A deleted task is offered back once it is out of the list.
        if (ch.fasrv.fanotes.desk.isHomeworkEventId(eventId)) return
        offerUndo(if (event.recurrence == "none" || event.recurrence.isBlank()) notice else series) {
            val now = calendar.value
            saveCalendar(now.copy(events = if (now.events.any { it.id == eventId }) now.events.map { if (it.id == eventId) event else it } else now.events + event))
        }
    }

    private fun saveCalendar(next: ch.fasrv.fanotes.desk.CalendarDocument) {
        val before = calendar.value
        calendarEditVersion += 1
        calendar.value = next
        if (changesHomeworkEvents(before, next)) return changeTasksOf(before, next)
        persistCalendarNote(serializeCalendarMarkdown(next))
    }

    /** The entry of a task is made from the task on every load. What was changed on it goes into the task, or it would be gone. */
    private fun changeTasksOf(before: ch.fasrv.fanotes.desk.CalendarDocument, after: ch.fasrv.fanotes.desk.CalendarDocument) {
        val vault = graph.vaultId
        viewModelScope.launch {
            managedNoteMutex.withLock {
                // Read failed, or an older change still waits: nothing is known about the task, so nothing is written.
                val read = if (graph.vaultId != vault || !saveWaiting(homeworkCopy)) null
                else withContext(Dispatchers.IO) { runCatching { managedText(ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH) } }.takeIf { it.isSuccess }
                val raw = read?.getOrNull()
                val tasks = read?.let { (loadHomeworkMarkdown(raw.orEmpty()) as? NoteMarkdownLoad.Ready)?.document }
                if (tasks == null) {
                    message.value = if (read == null) SAVE_FAILED_NOTICE else HOMEWORK_UNREADABLE
                    if (graph.vaultId == vault) loadCalendar()
                    return@launch
                }
                val edit = homeworkCalendarEdit(before, after, tasks)
                if (edit.homework != tasks) writeManaged(homeworkSave(serializeHomeworkMarkdown(edit.homework), raw, -1))
                tasks.tasks.singleOrNull { task -> edit.homework.tasks.none { it.id == task.id } }?.let(::offerTaskBack)
                if (edit.orphans.isNotEmpty()) message.value = TASK_GONE_NOTICE
                val shown = applyHomeworkToCalendar(calendar.value.copy(events = calendar.value.events + edit.orphans), edit.homework)
                calendar.value = shown
                persistCalendarNote(serializeCalendarMarkdown(shown))
            }
        }
    }

    fun swapSplit() {
        val (target, main) = swappedSplit(shownPath(), splitPath.value) ?: return
        val apart = unloaded.value != null || splitNote == null
        openPath(target, force = true)
        // Without the handwriting of both there is nothing to exchange in memory: each pane reads its new note.
        if (apart) viewModelScope.launch {
            openJob?.join()
            if (shownPath() == target && splitPath.value == null) loadSplit(main)
        }
    }

    private suspend fun swapSplitNow() {
        val split = splitNote ?: return
        val main = open.value ?: return
        val home = graph.vaultId
        if (swappedSplit(main.path, split.path) == null) return
        // Both panes are written first, never over a newer file (A-13). Work done meanwhile, in either of them, is in the
        // next round; somebody who writes on without a break gets the swap later.
        var rounds = 0
        while (true) {
            awaitPenUp(session, ::inkEdited)
            awaitPenUp(splitSession, ::splitChanged)
            saveNow()
            val loads = splitGeneration
            try {
                flushSplitNow()
            } catch (error: Exception) {
                scheduleSplitSave()
                throw error
            }
            finishSheetEdits()
            // A conflict reloads the split from disk, and a pane may show another note by now: nothing is left to swap.
            if (loads != splitGeneration || open.value?.path != main.path || splitNote?.path != split.path) return
            if (!dirty && !splitUnsaved.value && session.livePoints.isEmpty() && splitSession.livePoints.isEmpty()) break
            if (++rounds >= SAVE_ROUNDS) return
        }
        val savedSplit = (splitNote ?: split).copy(document = splitSession.document)
        val mainDocument = session.document
        val mainMarkdown = markdown.value
        val mainNote = open.value ?: main
        turnPage()
        turnSplit()
        session.replace(savedSplit.document)
        replaceSplitInk(mainDocument)
        splitNote = mainNote.copy(markdown = mainMarkdown, document = mainDocument)
        splitTextFieldBase = noteTextFieldBase?.takeIf { it.first == mainNote.path }
        splitMarkdown.value = mainMarkdown
        splitFolded.value = foldsForSections(mainMarkdown, mainDocument)
        splitTurn += 1
        splitPath.value = mainNote.path
        refreshSplitBackdrop(mainNote)
        open.value = noteOpened(savedSplit)
        recognition.pageOpened()
        markdown.value = savedSplit.markdown
        foldedHeadings.value = foldsForSections(savedSplit.markdown, savedSplit.document)
        rememberTab(savedSplit.path)
        rememberTags(savedSplit.path, savedSplit.markdown)
        refreshBacklinks(savedSplit.path)
        refreshOverlays()
        // Both notes are in their files, and a split save from before the exchange has nothing to say about the new one.
        // Said here, before the first wait: from now on both panes are written on, and such an edit stays unsaved.
        splitSaveJob?.cancel()
        splitSaveGeneration += 1
        unsaved.value = false
        savePhase.value = "saved"
        splitUnsaved.value = false
        loadBackdrop(savedSplit)
        if (graph.vaultId != home) return
        refreshBook(savedSplit)
        noteTrail.value = visitNote(noteTrail.value, savedSplit.path)
        rememberLastOpen(savedSplit.path)
        canvasToken.value += 1
        persistWorkspace()
    }

    /** Puts [path] in the second pane. The open note stays in the main pane. */
    fun openInSplit(path: String) {
        val target = splitPanePath(path, shownPath(), openTabs.value, noteTrail.value.entries)
        if (target == null) {
            message.value = "Öffne zuerst eine zweite Notiz für die geteilte Ansicht."
            return
        }
        if (target == splitPath.value && splitNote != null) return
        loadSplit(target)
    }

    /** Ctrl+\ on the desktop: open the second pane, or close it when it is already open. */
    fun toggleSplit() {
        if (splitPath.value != null) {
            closeSplit()
            return
        }
        val active = open.value?.path ?: return
        openInSplit(active)
    }

    /** The pages of a PDF in the second pane (empty for any other note). Same layout as the main pane's backdrop. */
    val splitBackdrop = MutableStateFlow<List<BackdropSlice>>(emptyList())
    private var splitBackdropJob: Job? = null

    private fun refreshSplitBackdrop(note: OpenNote?) {
        splitBackdropJob?.cancel()
        releaseBackdrop(splitBackdrop.value)
        splitBackdrop.value = emptyList()
        splitSession.fixedSheet = note?.kind == NoteKind.PDF
        loadSplitSheets(note)
        if (note == null || note.kind != NoteKind.PDF) return
        val path = note.path
        splitBackdropJob = viewModelScope.launch {
            var store: PdfPageStore? = null
            var shown = false
            var rendered: List<ch.fasrv.fanotes.ink.PdfRenderedPage> = emptyList()
            var prepared: ch.fasrv.fanotes.ink.PdfNoteInkSetup? = null
            var sideExists = false
            try {
                withContext(Dispatchers.Default) {
                    val bytes = notePdfBytes(path) ?: return@withContext
                    val file = File.createTempFile("fanotes-pdf-split", ".pdf")
                    var kept = false
                    try {
                        file.writeBytes(bytes)
                        val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                        try {
                            val renderer = openNotePdf(descriptor)
                            try {
                                rendered = readRenderedPdfPages(renderer, bytes)
                                sideExists = graph.vault.read(pdfSideCompanionPath(path)) != null
                                val setup = ch.fasrv.fanotes.ink.preparePdfNoteInk(note.document, note.payload, rendered, sideExists, isoNow())
                                prepared = setup
                                // Pages are drawn on demand at the second pane's own width (see PdfPageStore).
                                store = PdfPageStore(RendererPageSource(renderer, descriptor, file, setup.turns), pdfPageAspects(setup.pages), pdfPageBudget() / 2)
                                kept = true
                            } catch (error: Throwable) {
                                renderer.close()
                                throw error
                            }
                        } finally {
                            if (!kept) descriptor.close()
                        }
                    } finally {
                        if (!kept) file.delete()
                    }
                }
                if (splitPath.value != path) return@launch
                // Same frame as the main pane (see settlePdfInk); the second pane records no frame marker of its own.
                var setup = prepared
                if (setup != null && splitSession.document !== note.document) {
                    setup = ch.fasrv.fanotes.ink.preparePdfNoteInk(splitSession.document, note.payload, rendered, sideExists, isoNow())
                }
                if (setup != null && setup.document !== splitSession.document) replaceSplitInk(setup.document)
                if (setup != null) pdfLayouts.opened(path, setup)
                splitBackdrop.value = placePdfSlices(emptyList(), setup?.pages.orEmpty(), store)
                shown = true
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                message.value = if (ch.fasrv.fanotes.desk.pdfNeedsPassword(error.javaClass.simpleName, error.message.orEmpty())) {
                    "Dieses PDF ist passwortgeschützt. Öffne es im Hauptfenster."
                } else {
                    ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Notiz konnte nicht geöffnet werden.")
                }
            } finally {
                // A store never shown (another note, cancelled, failed) is not on any canvas.
                if (!shown) store?.close()
            }
        }
    }

    /** Reads the split note again (sync changed it); only when the split holds no unsaved edit. */
    private fun reloadSplit(path: String) {
        if (splitPath.value != path || splitUnsaved.value) return
        loadSplit(path, reload = true)
    }

    fun loadSplit(path: String, reload: Boolean = false) {
        startSplit(path, reload)
    }

    private fun startSplit(path: String, reload: Boolean): Job? {
        // A restored workspace names the split before its note is read (A-14): a split without a note still loads.
        if (path.isBlank() || (!reload && path == splitPath.value && splitNote != null)) return null
        val generation = ++splitGeneration
        val hold = graph.noteGate.hold(editorFiles(path))
        val saves = splitSaveGeneration
        return viewModelScope.launch {
            sheetsWritten()
            val read = try {
                withContext(Dispatchers.IO) { hold.take(); readForPane(path, shown = splitNote?.path == path) }
            } catch (error: Exception) {
                if (generation == splitGeneration) message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die Notiz konnte nicht geöffnet werden.")
                return@launch
            }
            val note = if (read.missing == null) sheetsStay(read.note) else read.note
            if (generation != splitGeneration) return@launch
            // Work done while a reload read the file stays, saved meanwhile or not: the page is newer than what was read.
            if (reload && (splitUnsaved.value || saves != splitSaveGeneration || splitSession.livePoints.isNotEmpty())) return@launch
            awaitPenUp(splitSession, ::splitChanged)
            if (generation != splitGeneration) return@launch
            if (reload && splitUnsaved.value) return@launch
            // Text typed into the old split note while this one was read is written to its note first, not replaced.
            var rounds = 0
            while (splitUnsaved.value) {
                val leaving = splitNote ?: break
                if (++rounds > SAVE_ROUNDS) return@launch
                val generationBefore = splitSaveGeneration + 1
                splitSaveJob?.cancel()
                splitSaveGeneration += 1
                val text = splitMarkdown.value
                var written = true
                try {
                    writeSplit(leaving, text, splitSession.document, reloadOnConflict = false)
                } catch (error: Exception) {
                    if (error is kotlinx.coroutines.CancellationException) throw error
                    if (!splitWorkCopy.write(leaving, text, splitSession.document)) {
                        // Neither the note nor app storage took the work: the split keeps it, and tries again.
                        message.value = if (splitWorkCopy.partial) SAVE_FAILED_NOTICE else WORK_NOT_KEPT_NOTICE
                        scheduleSplitSave()
                        return@launch
                    }
                    message.value = workKept(leaving.title)
                    written = false
                }
                if (generation != splitGeneration) return@launch
                // Work done during the write is in the next round.
                if (splitSaveGeneration == generationBefore) {
                    splitUnsaved.value = false
                    if (written) splitWorkCopy.saved()
                }
                awaitPenUp(splitSession, ::splitChanged)
            }
            splitWorkCopy = WorkCopy()
            turnSplit()
            replaceSplitInk(note.document)
            splitNote = note.takeIf { read.missing == null }?.also(::rememberPdf)
            splitUnloaded.value = read.missing?.let { UnloadedNote(note.path, note.title, note.kind, it) }
            splitTextFieldBase = note.path to ch.fasrv.fanotes.desk.parseNoteTextFields(note.payload.array("textFields"))
            splitMarkdown.value = note.markdown
            splitFolded.value = foldsForSections(note.markdown, note.document)
            // Converted meanwhile: shown under its new name, like the main pane does.
            val shown = if (ch.fasrv.fanotes.vault.isFanotePath(note.path)) note.path else path
            rememberTab(shown)
            rememberTags(shown, note.markdown)
            if (!reload && shown != splitPath.value) splitTurn += 1
            splitPath.value = shown
            publishOpenNotes()
            splitUnsaved.value = false
            if (read.missing != null) graph.busy.clear(SPLIT_BUSY_OWNER)
            refreshSplitBackdrop(note)
            persistWorkspace()
        }.also { it.invokeOnCompletion { hold.release() } }
    }

    fun toggleSplitSection(id: String) {
        val index = ch.fasrv.fanotes.ink.topLevelSectionIndex(splitSession.document, id)
        toggleSectionOf(splitSession, id)
        val collapsed = ch.fasrv.fanotes.ink.sectionsOf(splitSession.document).find { it.id == id }?.collapsed == true
        val line = if (index >= 0) ch.fasrv.fanotes.desk.headingLineForSection(splitMarkdown.value, index) else null
        if (line != null) {
            splitFolded.value = if (collapsed) splitFolded.value + line else splitFolded.value - line
        }
        splitChanged()
    }

    fun toggleSplitHeading(line: Int) {
        if (ch.fasrv.fanotes.desk.headingFoldRange(splitMarkdown.value, line) == null && line !in splitFolded.value) return
        val collapse = line !in splitFolded.value
        splitFolded.value = if (collapse) splitFolded.value + line else splitFolded.value - line
        syncHeadingSection(splitSession, splitMarkdown.value, line, collapse)
        splitChanged()
    }

    fun toggleSplitHeadingAtVisibleLine(visibleLine: Int) {
        val line = ch.fasrv.fanotes.desk.headingLineForFoldMarker(splitMarkdown.value, splitFolded.value, visibleLine) ?: return
        toggleSplitHeading(line)
    }

    fun foldSplitCommand(command: String, visibleOffset: Int) {
        val next = ch.fasrv.fanotes.desk.headingFoldCommand(splitMarkdown.value, splitFolded.value, command, visibleOffset) ?: return
        val previous = splitFolded.value
        if (next == previous) return
        splitFolded.value = next
        for (line in next - previous) syncHeadingSection(splitSession, splitMarkdown.value, line, true)
        for (line in previous - next) syncHeadingSection(splitSession, splitMarkdown.value, line, false)
        splitChanged()
    }

    private fun syncHeadingSection(target: ch.fasrv.fanotes.ink.InkSession, markdown: String, line: Int, collapse: Boolean) {
        val index = ch.fasrv.fanotes.desk.sectionIndexForHeading(markdown, line)
        if (index < 0) return
        val section = ch.fasrv.fanotes.ink.topLevelSections(target.document).getOrNull(index) ?: return
        if (section.collapsed == collapse) return
        toggleSectionOf(target, section.id)
    }

    /** An edit of the text visible in the split, leaving folded heading bodies in the note. */
    internal fun updateSplitVisible(previousVisible: String, nextVisible: String, from: ShownPage = shownSplit) {
        if (previousVisible == nextVisible) return
        if (from !== shownSplit) return changeLeft(from) { it.withVisibleText(previousVisible, nextVisible) }
        if (splitFolded.value.isEmpty()) {
            updateSplitMarkdown(nextVisible)
            return
        }
        val full = ch.fasrv.fanotes.desk.applyFoldedEdit(splitMarkdown.value, splitFolded.value, previousVisible, nextVisible)
        splitFolded.value = ch.fasrv.fanotes.desk.shiftFoldedLines(splitMarkdown.value, full, splitFolded.value)
        updateSplitMarkdown(full)
    }

    fun updateSplitMarkdown(value: String) {
        val note = splitNote ?: return
        if (value == splitMarkdown.value) return
        splitNote = note.copy(markdown = value)
        splitMarkdown.value = value
        rememberTags(note.path, value)
        scheduleSplitSave()
    }

    fun splitChanged() {
        if (splitNote == null) {
            // No note takes this work: it does not stay on the page as if it were kept.
            if (splitSession.document.strokes.isNotEmpty()) replaceSplitInk(splitSession.document.copy(strokes = emptyList()))
            splitPenRefused()
            return
        }
        scheduleSplitSave()
    }

    private fun scheduleSplitSave() {
        graph.quiet.touched()
        if (!splitUnsaved.value) splitAutosaveLimit.taken()
        val waitMs = splitAutosaveLimit.changed(ch.fasrv.fanotes.desk.editorMetrics(deskSettings.value).autosaveMs)
        splitUnsaved.value = true
        splitNote?.let { note ->
            // Sync leaves the split note alone while it holds an unsaved edit (A-12).
            val famd = if (note.path.endsWith(".famd")) note.path else companionPath(note.path, ".famd")
            graph.busy.set(SPLIT_BUSY_OWNER, setOf(note.path, famd) + note.inkRecordPaths())
        }
        val generation = ++splitSaveGeneration
        splitSaveJob?.cancel()
        splitSaveJob = viewModelScope.launch {
            // A newer edit cancels only this wait: writeSplit runs to its end.
            kotlinx.coroutines.delay(waitMs)
            var attempt = 0
            var noticed = false
            while (true) {
                val note = splitNote ?: return@launch
                try {
                    writeSplit(note, splitMarkdown.value, splitSession.document)
                    if (generation == splitSaveGeneration) {
                        splitUnsaved.value = false
                        graph.busy.clear(SPLIT_BUSY_OWNER)
                        splitWorkCopy.saved()
                    }
                    return@launch
                } catch (error: kotlinx.coroutines.CancellationException) {
                    throw error
                } catch (error: Exception) {
                    // A full disk or a folder that went away: say so once and retry, instead of ending the app (A-12).
                    if (!noticed) {
                        noticed = true
                        message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, SAVE_FAILED_NOTICE)
                        splitWorkCopy.write(note, splitMarkdown.value, splitSession.document)
                    }
                }
                kotlinx.coroutines.delay(ch.fasrv.fanotes.desk.saveRetryDelayMs(attempt))
                attempt += 1
            }
        }
    }

    fun defaultCreateFolder(): String {
        val folders = mutableSetOf<String>()
        fun walk(nodes: List<VaultNode>) {
            for (node in nodes) {
                if (node.kind == NoteKind.FOLDER) {
                    folders += node.path
                    walk(node.children)
                }
            }
        }
        walk(tree.value)
        return ch.fasrv.fanotes.desk.defaultNoteParent(deskSettings.value["default-folder"], folders)
    }

    fun reviewFlashcard(cardId: String, grade: String) {
        val today = java.time.LocalDate.now().toString()
        if (ch.fasrv.fanotes.desk.storedCardsUnreadable(markdown.value)) {
            message.value = "Die Karte konnte nicht gespeichert werden."
            return
        }
        val next = applyReview(markdown.value, cardId, grade, today)
        updateMarkdown(next)
    }

    fun cardsToday() = cardsFromMarkdown(markdown.value, java.time.LocalDate.now().toString())

    /** A picture of a flashcard: a vault file (`.fanotes/worksheets/...`) or an old data URL. */
    suspend fun readStudyBitmap(ref: String): Bitmap? = withContext(Dispatchers.IO) {
        val bytes = if (ref.startsWith("data:image/")) {
            runCatching { android.util.Base64.decode(ref.substringAfter("base64,"), android.util.Base64.DEFAULT) }.getOrNull()
        } else {
            runCatching { graph.vault.read(ref) }.getOrNull()
        }
        bytes?.let { decodePaperImage(it) }
    }

    /** A small preview of a vault picture for the editors: decoded at about [edgePx], never at full size. */
    suspend fun readStudyThumb(ref: String, edgePx: Int): Bitmap? = withContext(Dispatchers.IO) {
        val bytes = if (ref.startsWith("data:image/")) {
            runCatching { android.util.Base64.decode(ref.substringAfter("base64,"), android.util.Base64.DEFAULT) }.getOrNull()
        } else {
            runCatching { graph.vault.read(ref) }.getOrNull()
        } ?: return@withContext null
        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= edgePx.coerceAtLeast(32)) sample *= 2
        runCatching { android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }) }.getOrNull()
    }

    /**
     * A picture for a picture plate or a key's comparison image: shrunk like the note's other study pictures and stored
     * as a file in the vault (`.fanotes/worksheets/`, the same place the desktop uses). [onDone] gets the vault path (null on
     * failure) and a name taken from the file.
     */
    fun importStudyPlateImage(uri: Uri, onDone: (String?, String) -> Unit) {
        val resolver = getApplication<Application>().contentResolver
        val name = uri.lastPathSegment?.substringAfterLast('/')?.substringBeforeLast('.').orEmpty().take(120)
        viewModelScope.launch {
            var tooLarge = false
            val path = withContext(Dispatchers.IO) {
                try {
                    val bytes = readUriCapped(uri, STUDY_IMAGE_INPUT_MAX_BYTES) ?: return@withContext null
                    val payload = StudyImageImport.encode(bytes, resolver.getType(uri).orEmpty()) ?: return@withContext null
                    val png = payload.dataUrl.startsWith("data:image/png")
                    val raw = android.util.Base64.decode(payload.dataUrl.substringAfter("base64,"), android.util.Base64.DEFAULT)
                    val target = ".fanotes/worksheets/${java.util.UUID.randomUUID()}.${if (png) "png" else "jpg"}"
                    graph.vault.write(target, raw)
                    target
                } catch (_: StudyImageTooLarge) {
                    tooLarge = true
                    null
                } catch (_: OutOfMemoryError) {
                    tooLarge = true
                    null
                } catch (_: Exception) {
                    null
                }
            }
            if (path == null) message.value = if (tooLarge) "Das Bild ist zu gross." else "Das Bild konnte nicht gelesen werden. Wähle eine andere Bilddatei."
            onDone(path, name)
        }
    }

    // -- deck-wide flashcards ---------------------------------------------------------------

    data class DeckState(val loading: Boolean = false, val loaded: Boolean = false, val cards: List<ch.fasrv.fanotes.study.DeckCard> = emptyList())

    val deck = MutableStateFlow(DeckState())
    private val deckSources = HashMap<String, Pair<Long, String>>()

    /** Scans the vault's Markdown notes for cards (only notes that can hold cards are kept in memory) and builds the queue. */
    fun loadDeck() {
        if (deck.value.loading) return
        deck.value = deck.value.copy(loading = true)
        viewModelScope.launch {
            val today = java.time.LocalDate.now().toString()
            val cards = withContext(Dispatchers.IO) {
                val seen = HashSet<String>()
                val notes = ArrayList<Pair<String, String>>()
                for (file in runCatching { ch.fasrv.fanotes.vault.markdownNoteFiles(graph.vault) }.getOrDefault(emptyList())) {
                    val entry = file.entry
                    val converted = ch.fasrv.fanotes.vault.isFanotePath(entry.path)
                    // An archive also holds pictures and its preview: the limit is for its text.
                    if (!converted && entry.size > 2_000_000L) continue
                    seen += entry.path
                    // An open note changes in its working copy, not in its archive's file time.
                    val known = deckSources[entry.path].takeUnless { converted && graph.fanoteWorkspace.sessionIfOpen(entry.path) != null }
                    val text = if (known != null && known.first == entry.mtimeMs) known.second
                    else (runCatching {
                        if (converted) graph.store.peekFanoteText(entry.path, 2_000_000L) else graph.vault.read(entry.path)?.decodeToString()
                    }.getOrNull().orEmpty()).also {
                        deckSources[entry.path] = entry.mtimeMs to if (ch.fasrv.fanotes.study.noteMayHaveCards(it)) it else ""
                    }
                    if (text.isNotEmpty()) notes += entry.path to text
                }
                deckSources.keys.retainAll(seen)
                ch.fasrv.fanotes.study.deckCardsOf(notes, today)
            }
            deck.value = DeckState(loading = false, loaded = true, cards = cards)
        }
    }

    /** Grades a card of any note. The open note is changed in the editor, every other one is saved like a normal edit. */
    fun reviewDeckCard(card: ch.fasrv.fanotes.study.DeckCard, grade: String) {
        val today = java.time.LocalDate.now().toString()
        if (card.path == open.value?.path) {
            reviewFlashcard(card.card.id, grade)
            replaceDeckNote(card.path, markdown.value, today)
            return
        }
        viewModelScope.launch {
            val next = withContext(Dispatchers.IO) {
                runCatching { graph.noteGate.holding(card.path) {
                    val note = graph.store.readNote(card.path)
                    check(!ch.fasrv.fanotes.desk.storedCardsUnreadable(note.markdown)) { "unreadable cards block" }
                    val updated = ch.fasrv.fanotes.desk.applyReview(note.markdown, card.card.id, grade, today)
                    graph.store.save(note, note.document, updated)
                    updated
                } }.getOrNull()
            }
            if (next == null) message.value = "Die Karte konnte nicht gespeichert werden."
            else {
                deckSources.remove(card.path)
                replaceDeckNote(card.path, next, today)
            }
        }
    }

    private fun replaceDeckNote(path: String, markdown: String, today: String) {
        val fresh = ch.fasrv.fanotes.study.deckCardsOf(listOf(path to markdown), today)
        deck.value = deck.value.copy(cards = deck.value.cards.filter { it.path != path } + fresh)
    }

    /** Preselected actions for the AI panel, e.g. "Lernfragen erstellen" from the flashcard screen; read once. */
    var aiPreset: Set<String>? = null

    fun openAiFor(vararg actions: String) {
        aiPreset = actions.toSet()
        openAi()
    }

    fun loadVaultMeta() {
        viewModelScope.launch {
            val loaded = withContext(Dispatchers.IO) {
                val books = readVaultMeta(SUBJECT_BOOKS_PATH, emptyList(), ::parseSubjectBooks)
                val colors = readVaultMeta(FOLDER_COLORS_PATH, emptyMap(), ::parseFolderColors)
                books to colors
            }
            books.value = loaded.first
            folderColors.value = loaded.second
        }
    }

    fun loadStudy() {
        viewModelScope.launch {
            study.value = withContext(Dispatchers.IO) {
                val notes = ch.fasrv.fanotes.vault.markdownNoteFiles(graph.vault)
                    .take(240)
                    .map { it.path to parsePageStats(ch.fasrv.fanotes.vault.pageStatsOf(graph.vault, it)) }
                aggregateStudy(notes)
            }
        }
    }

    fun createFromTemplate(id: String) {
        val template = NOTE_TEMPLATES.find { it.id == id } ?: return
        val folder = open.value?.path?.substringBeforeLast('/', "").orEmpty()
        viewModelScope.launch {
            val result = withContext(Dispatchers.IO) {
                ch.fasrv.fanotes.desk.createNoteFromTemplate(graph.store, folder, template.fileName, template.markdown)
            }
            when (result) {
                is ch.fasrv.fanotes.desk.TemplateCreateResult.Created -> {
                    refreshTree()
                    openPath(result.path, force = true)
                    destination.value = "notes"
                }
                ch.fasrv.fanotes.desk.TemplateCreateResult.Exists -> message.value = "Die Vorlage existiert in diesem Ordner schon."
                is ch.fasrv.fanotes.desk.TemplateCreateResult.Failed -> message.value = "Die Vorlage konnte nicht erstellt werden."
            }
        }
    }

    fun refreshNoteHistory() {
        val note = open.value
        historyComparison.value = null
        if (note == null) {
            showHistory(ch.fasrv.fanotes.vault.NoteHistoryList(emptyList(), emptyList()))
            historyBusy.value = false
            return
        }
        historyBusy.value = true
        viewModelScope.launch {
            try {
                showHistory(withContext(Dispatchers.IO) { historyOf(note) })
            } finally {
                historyBusy.value = false
            }
        }
    }

    private fun showHistory(list: ch.fasrv.fanotes.vault.NoteHistoryList) {
        noteHistory.value = list.versions
        otherNoteHistory.value = list.ofAnother
    }

    /** The history of [note]. Versions over their time go only when the note is certainly there. */
    private fun historyOf(note: OpenNote): ch.fasrv.fanotes.vault.NoteHistoryList {
        val there = runCatching { graph.vault.exists(note.path) }.getOrDefault(false) &&
            (note.created != null || !ch.fasrv.fanotes.vault.isFanotePath(note.path))
        return ch.fasrv.fanotes.vault.listNoteHistories(graph.vault, historyPathFor(note), if (there) ch.fasrv.fanotes.vault.HistoryNote(note.created) else null)
    }

    /** Opens a version of another note that had this path as a new note. The open note and the version stay as they are. */
    fun openVersionAsNote(snapshotId: String) {
        val note = open.value ?: return
        if (openingVersion) return
        openingVersion = true
        viewModelScope.launch {
            val restored = try {
                saveNow()
                // Not cut short when this screen goes away: the new note is whole or not there.
                withContext(Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                    val ui = ch.fasrv.fanotes.desk.ChromeText::ui
                    val path = historyPathFor(note)
                    val file = readNoteHistory(graph.vault, path, snapshotId)
                    graph.noteGate.holdingAll {
                        ch.fasrv.fanotes.vault.restoreVersionAsNote(graph.store, graph.vault, path, file, ui("(wiederhergestellt)"), ui("Unbekannte Notiz"))
                    }
                }
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die ältere Version konnte nicht geöffnet werden.")
                return@launch
            } finally {
                openingVersion = false
            }
            historyOpen.value = false
            loadTree()
            graph.engine.notifyLocalChange()
            openPath(restored.path)
            destination.value = "notes"
            message.value = if (restored.complete) "Als neue Notiz geöffnet. Die Version bleibt im Verlauf."
                else "Als neue Notiz geöffnet. Falls ein PDF oder Bilder dazugehörten, sind sie nicht mehr da."
        }
    }

    private var openingVersion = false

    fun compareHistory(snapshotId: String) {
        val note = open.value ?: return
        val current = markdown.value
        viewModelScope.launch {
            val text = withContext(Dispatchers.IO) {
                runCatching { formatNoteDiff(readNoteHistory(graph.vault, historyPathFor(note), snapshotId).content, current) }
                    .getOrElse { error ->
                        message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Der Vergleich ist fehlgeschlagen.")
                        return@withContext null
                    }
            } ?: return@launch
            historyComparison.value = snapshotId to text
        }
    }

    fun restoreHistory(snapshotId: String) {
        val note = open.value ?: return
        viewModelScope.launch {
            // What is on the page now is saved first (so it stays in the history), and a failed read must not end the app.
            val file = try {
                saveNow()
                val old = withContext(Dispatchers.IO) { readNoteHistory(graph.vault, historyPathFor(note), snapshotId) }
                // Work done while the old version was read is saved too, before that version takes its place.
                awaitPenUp(session, ::inkEdited)
                saveNow()
                // The ordinary history takes a version every 12 hours: the state replaced here must be in it.
                open.value?.takeIf { it.path == note.path }?.let { current -> withContext(Dispatchers.IO) { graph.store.keepInHistory(current) } }
                old
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                message.value = ch.fasrv.fanotes.desk.userVisibleFailure(error, "Die ältere Version konnte nicht wiederhergestellt werden.")
                return@launch
            }
            // The snapshot belongs to the note it was read for; never restore it into another note.
            if (open.value?.path != note.path) return@launch
            val inkSource = file.companion?.takeIf { it.isNotEmpty() } ?: file.content
            val payload = runCatching { parseFamd(inkSource) }.getOrNull()?.payload
            val ink = payload?.obj("ink")
            if (payload != null && ink != null) {
                session.replace(parseInkDocument(ink, note.title, payload.string("paperStyle") ?: note.document.paperStyle, isoNow()))
                canvasToken.value += 1
            }
            val restored = stripFamdPayload(file.content)
            updateMarkdown(restored)
            // An ink-only difference leaves the text equal: the restore must still be saved.
            noteChanged()
            foldedHeadings.value = foldsForSections(restored, session.document)
            message.value = "Ältere Version wiederhergestellt. Speichern sichert sie."
            historyOpen.value = false
            destination.value = "notes"
        }
    }

    fun cycleFolderColor(path: String) {
        val current = folderColors.value
        val index = FOLDER_COLOR_CHOICES.indexOf(current[path])
        val color = if (index < 0) FOLDER_COLOR_CHOICES.first() else FOLDER_COLOR_CHOICES.getOrNull(index + 1)
        setFolderColor(path, color)
    }

    fun setFolderColor(path: String, color: String?) {
        viewModelScope.launch {
            changeFolderColors { withFolderColor(it, path, color) }
            graph.engine.notifyLocalChange()
        }
    }

    data class ConflictReview(val path: String, val copyPath: String, val remote: String, val local: String)

    val conflictReview = MutableStateFlow<ConflictReview?>(null)

    fun openConflictReview(conflict: SyncConflict) {
        viewModelScope.launch {
            conflictReview.value = withContext(Dispatchers.IO) {
                ConflictReview(
                    conflict.path,
                    conflict.copyPath,
                    graph.vault.read(conflict.path)?.decodeToString().orEmpty(),
                    graph.vault.read(conflict.copyPath)?.decodeToString().orEmpty(),
                )
            }
        }
    }

    fun closeConflictReview() {
        conflictReview.value = null
    }

    /** The text of an open note against its file: line endings and the final newline do not count as an edit. */
    private fun sameNoteText(open: String, disk: String?): Boolean =
        disk != null && open.replace("\r\n", "\n").trimEnd('\n') == disk.replace("\r\n", "\n").trimEnd('\n')

    /**
     * Applies the choice made in the conflict review. Unsaved work of the note, in whichever pane shows it, survives:
     * what the chosen version would replace is written to one complete conflict copy first (text, strokes, boxes, links),
     * anything else is saved to the note first. No save of the panes runs between that and the change of the files, and
     * what is written or drawn until the chosen version is on screen goes into the same copy. When the work cannot be
     * kept, the files stay as they are and the note stays open and unsaved.
     */
    fun resolveConflict(conflict: SyncConflict, choice: String) {
        viewModelScope.launch {
            var rounds = 0
            while (true) {
                val pane = paneOfConflict(conflict.path)
                if (pane != null && pane.waits && !choiceReplacesWork(pane, conflict.path, choice)) {
                    val saved = try { pane.save(); true } catch (error: kotlinx.coroutines.CancellationException) { throw error } catch (error: Exception) { false }
                    if (!saved || (pane.waits && ++rounds >= SAVE_ROUNDS)) {
                        message.value = "Die Notiz konnte nicht gespeichert werden."
                        return@launch
                    }
                    if (pane.waits) continue
                }
                val done = saveMutex.withLock {
                    withContext(kotlinx.coroutines.NonCancellable) { withSplitHeld(pane) { chooseVersion(pane, conflict, choice) } }
                }
                if (done) return@launch
            }
        }
    }

    /** A pane that shows the note of a conflict. */
    private inner class ConflictPane(val split: Boolean) {
        val note get() = if (split) splitNote else open.value
        val text get() = if (split) splitMarkdown.value else markdown.value
        val document get() = if (split) splitSession.document else session.document
        /** Unsaved work waits here. */
        val waits get() = if (split) splitUnsaved.value else dirty
        /** Counts every kind of edit: a letter, a stroke, a box. */
        val edits get() = if (split) splitSaveGeneration else editRevision
        val page get() = if (split) shownSplit else shownPage
        /** Changes when a note is asked for in this pane. */
        val asked get() = if (split) splitGeneration else openGeneration

        suspend fun save() {
            if (!split) return saveNow()
            try { flushSplitNow() } catch (error: Exception) { scheduleSplitSave(); throw error }
        }

        /** All of the work is in the conflict copy. */
        fun taken() {
            if (split) {
                splitSaveJob?.cancel()
                splitWorkTaken += 1
                splitUnsaved.value = false
                graph.busy.clear(SPLIT_BUSY_OWNER)
            } else {
                saveJob?.cancel()
                dirty = false
                unsaved.value = false
                graph.busy.clear(EDITOR_BUSY_OWNER)
            }
        }

        fun reload(path: String): Job? =
            if (split) startSplit(path, reload = true) else { openPath(path, force = true, replacesChangedFile = true); openJob }
    }

    private fun paneOfConflict(path: String): ConflictPane? {
        fun shows(note: OpenNote?) = note != null && (note.path == path || isInkFileOf(note, path))
        return if (shows(open.value)) ConflictPane(split = false) else if (shows(splitNote)) ConflictPane(split = true) else null
    }

    private fun isInkFileOf(note: OpenNote, path: String) =
        path.endsWith(".famd") && !ch.fasrv.fanotes.vault.isFanotePath(note.path) && (note.path == path || companionPath(note.path, ".famd") == path)

    /** Whether the file that changes is the one the unsaved work would be saved to: then a save would not keep it. */
    private suspend fun choiceReplacesWork(pane: ConflictPane, path: String, choice: String): Boolean {
        val note = pane.note ?: return false
        if (ch.fasrv.fanotes.vault.isFanotePath(note.path)) return choice != "remote" && note.kind != NoteKind.PDF
        if (isInkFileOf(note, path)) return choice != "remote"
        if (!ch.fasrv.fanotes.desk.isMarkdownConflictPath(path) || note.kind == NoteKind.PDF) return false
        // An edit that left the text as it is on disk (a stroke, a moved box) is saved beside it, in a file that stays.
        val onDisk = withContext(Dispatchers.IO) { runCatching { graph.vault.read(path)?.decodeToString() }.getOrNull() }
        return !sameNoteText(pane.text, onDisk)
    }

    /** The saves of the split wait while [work] runs, and the one that was running is over. */
    private suspend fun withSplitHeld(pane: ConflictPane?, work: suspend () -> Boolean): Boolean {
        if (pane?.split != true) return work()
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        splitChoice = held
        return try {
            splitSaveMutex.withLock { }
            work()
        } finally {
            splitChoice = null
            held.complete(Unit)
        }
    }

    /** False: the pane shows another note by now, or has work that must be saved first. Nothing has changed then. */
    private suspend fun chooseVersion(pane: ConflictPane?, conflict: SyncConflict, choice: String): Boolean {
        val shown = pane?.note
        if (paneOfConflict(conflict.path)?.split != pane?.split) return false
        if (pane != null && pane.waits && !choiceReplacesWork(pane, conflict.path, choice)) return false
        val asked = pane?.asked
        var copy: WorkInCopy? = null
        if (pane != null && shown != null && pane.waits) {
            copy = WorkInCopy(pane, shown.path)
            if (!copy.write()) {
                copy.discard()
                message.value = "Die Notiz konnte nicht gespeichert werden."
                return true
            }
        }
        val chosen = withContext(Dispatchers.IO) {
            runCatching {
                // What was saved but is not in the archive yet is in the copy too: it must not become a second one.
                if (copy != null && ch.fasrv.fanotes.vault.isFanotePath(conflict.path)) graph.fanoteWorkspace.pack(conflict.path)
                ch.fasrv.fanotes.vault.resolveConflictFiles(graph.vault, conflict.path, conflict.copyPath, choice) { gone ->
                    kotlinx.coroutines.runBlocking { graph.engine.markDeleted(gone) }
                }
            }.isSuccess
        }
        if (!chosen) {
            copy?.discard()
            refreshTree()
            message.value = "Der Konflikt konnte nicht gelöst werden."
            return true
        }
        if (conflictReview.value?.copyPath == conflict.copyPath) conflictReview.value = null
        graph.engine.dismissConflict(conflict.copyPath)
        graph.engine.notifyLocalChange()
        refreshTree()
        if (pane != null && shown != null) showChosen(pane, shown.path, asked, copy)
        message.value = if (copy != null) "Konflikt gelöst. Deine ungespeicherten Änderungen liegen in einer Konfliktkopie." else "Konflikt gelöst."
        return true
    }

    /** Reads the note again. Work done until it is on screen goes into [copy]; without one, its own save makes it. */
    private suspend fun showChosen(pane: ConflictPane, path: String, askedBefore: Int?, copy: WorkInCopy?) {
        var asked = askedBefore
        while (true) {
            if (copy != null) {
                // Not written: the work stays open and unsaved, and its save finds the changed file.
                if (pane.note?.path == path && pane.waits && !copy.write()) return
                // An insertion that was not saved yet is in the copy, with its pictures.
                graph.pendingInserts.settled(path)
                if (pane.note?.path == path) pane.taken()
            }
            // The user asked for another note meanwhile: that one comes, not this one.
            if (pane.note?.path != path || pane.asked != asked) return
            val page = pane.page
            val reading = pane.reload(path) ?: return
            asked = pane.asked
            kotlinx.coroutines.selects.select<Unit> {
                page.turned.onAwait { }
                reading.onJoin { }
            }
            // The page is turned in the middle of the opening: that step ends first.
            kotlinx.coroutines.yield()
            if (pane.page !== page || copy == null || !pane.waits) return
        }
    }

    /** The unsaved work of [pane] as one complete note beside [path]. */
    private inner class WorkInCopy(private val pane: ConflictPane, private val path: String) {
        private val made = java.util.concurrent.CopyOnWriteArrayList<String>()
        private var note: OpenNote? = null
        private var edits = -1

        /** Writes until the copy has everything. False: it could not be written. */
        suspend fun write(): Boolean {
            while (true) {
                if (!pane.split) flushPendingKeystrokes()
                val now = pane.note?.takeIf { it.path == path } ?: return note != null
                if (note != null && edits == pane.edits) return true
                val text = pane.text
                val document = pane.document
                val seen = pane.edits
                try {
                    note = withContext(Dispatchers.IO) { put(now.copy(markdown = text), text, document) }
                } catch (error: Exception) {
                    graph.deviceJournal.saveFailed(path, error)
                    return false
                }
                edits = seen
            }
        }

        private fun put(now: OpenNote, text: String, document: ch.fasrv.fanotes.ink.InkDocument): OpenNote {
            val had = note
            val archive = ch.fasrv.fanotes.vault.isFanotePath(path)
            val written = if (had != null) {
                graph.store.save(had.copy(payload = now.payload), document, text)
            } else {
                val store = if (archive) graph.store else ch.fasrv.fanotes.vault.NoteStore(BesideNote(graph.vault, now, made), graph::noteSaved)
                val target = try {
                    // A stamp no file has: the store takes the note for changed on disk and writes its complete conflict copy.
                    store.save(now.copy(diskStamp = ch.fasrv.fanotes.vault.NoteDiskStamp("", "")), document, text, guardDisk = true)
                    throw IllegalStateException("No conflict copy was written.")
                } catch (copied: ch.fasrv.fanotes.vault.NoteChangedOnDiskException) {
                    copied.conflictPath
                }
                if (archive) made += target
                graph.store.readNote(target)
            }
            // The pictures go into the archive when it is packed.
            if (archive) graph.fanoteWorkspace.pack(written.path, force = true)
            return written
        }

        /** The choice was not made: the work is still open, and its copy would be a second one. */
        suspend fun discard() = withContext(Dispatchers.IO) {
            for (file in made.distinct()) runCatching {
                if (ch.fasrv.fanotes.vault.isFanotePath(file)) graph.store.delete(file)
                else if (graph.vault.exists(file)) graph.vault.delete(file)
            }
            Unit
        }
    }

    /** The vault for writing a copy of [note]: its ink file reads as changed, and [made] lists what was written. */
    private class BesideNote(private val vault: ch.fasrv.fanotes.vault.VaultIo, note: OpenNote, private val made: MutableList<String>) : ch.fasrv.fanotes.vault.VaultIo by vault {
        private val ink = if (note.path.endsWith(".famd")) note.path else companionPath(note.path, ".famd")
        override fun read(path: String): ByteArray? = if (path == ink) null else vault.read(path)
        override fun isReadOnly(path: String) = false
        override fun write(path: String, bytes: ByteArray) {
            made += path
            vault.write(path, bytes)
        }
    }

    private fun historyPathFor(note: OpenNote): String = graph.store.historyPath(note)

    fun openWikiTarget(target: String, anchor: String? = null) {
        val file = target.substringBefore('#').trim()
        val hash = anchor?.trim()?.removePrefix("#")?.takeIf { it.isNotEmpty() }
            ?: target.substringAfter('#', "").trim().takeIf { it.isNotEmpty() }
        if (file.isEmpty()) return
        val source = open.value?.path
        val home = graph.vaultId
        viewModelScope.launch {
            val notes = flatNotes().map { it.path }
            // Reads the short list of numbered names, and the head of the archives that have the name in the link.
            val path = withContext(Dispatchers.IO) {
                resolveWikiTarget(file, notes, source, ch.fasrv.fanotes.vault.noteAliases(graph.vault), oldPathOf = { ch.fasrv.fanotes.vault.notePathOutside(graph.vault, it) })
            }
            if (graph.vaultId != home) return@launch
            when {
                path == null -> { message.value = "Keine Notiz für [[${file}]]."; return@launch }
                open.value?.path == path -> jumpToHeading(markdown.value, hash)
                else -> openPath(path, headingAnchor = hash)
            }
            destination.value = "notes"
        }
    }

    private fun jumpToHeading(markdown: String, anchor: String?) {
        val line = anchor?.let { ch.fasrv.fanotes.desk.headingAnchorLine(markdown, it) } ?: return
        showText.value = true
        outlineJump.value = line
    }

    private fun refreshBacklinks(path: String) {
        viewModelScope.launch {
            val notes = withContext(Dispatchers.IO) {
                flatNotes().map { node ->
                    node.path to runCatching { graph.store.peekNote(node.path).markdown }.getOrDefault("")
                }
            }
            if (open.value?.path != path) return@launch
            backlinks.value = backlinksFor(path, notes)
        }
    }

    fun wordCountNow() = ch.fasrv.fanotes.desk.statusWordCount(settledMarkdown.value)

    fun applyProfile(profile: String, names: Set<String>? = null) {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                val existing = graph.vault.walkFiles().map { it.path }
                val templates = templatesToSeed(existing, profile)
                val chosen = profileFolders(profile).filter { names == null || it.name in names }
                for (folder in chosen) runCatching { graph.store.createFolder("", folder.name) }
                changeFolderColors { base -> chosen.fold(base) { colors, folder -> withFolderColor(colors, folder.name, folder.color) } }
                if (templates.isNotEmpty()) {
                    runCatching { graph.store.createFolder("", TEMPLATES_FOLDER) }
                    for (template in templates) {
                        val path = runCatching { graph.store.createMarkdown(TEMPLATES_FOLDER, template.fileName) }.getOrNull()
                            ?: templatePath(template)
                        if (!graph.vault.exists(path)) continue
                        val note = graph.store.readNote(path)
                        graph.store.save(note, note.document, template.markdown)
                    }
                }
            }
            updateDesk("profile", profile)
            updateDesk("welcomed", "yes")
            refreshTree()
            message.value = "Profil eingerichtet."
        }
    }

    fun syncDeviceName(): String = graph.deviceName()

    fun setSyncDeviceName(name: String) {
        graph.setDeviceName(name)
    }

    fun syncAutomatic(): Boolean = graph.automatic()

    fun setSyncAutomatic(enabled: Boolean) {
        graph.setAutomatic(enabled)
    }

    fun toggleLocalFolder(path: String) {
        updateDesk("sync-excluded", ch.fasrv.fanotes.sync.toggleSyncPrefix(deskSettings.value["sync-excluded"].orEmpty(), path))
    }

    fun updateCustomCss(value: String) {
        val stored = value.take(ch.fasrv.fanotes.desk.CUSTOM_CSS_MAX)
        customCss.value = stored
        graph.writeCustomCss(stored)
    }

    fun effectiveDesk(): Map<String, String> = ch.fasrv.fanotes.desk.deskWithCustomCss(deskSettings.value, customCss.value)

    /** What the `.fanote` conversion of this vault did last. */
    val fanoteRolloutStatus get() = graph.fanoteRolloutStatus

    /** The `.fanote` flag; switched on, the conversion runs when it is due (see [AppGraph.runFanoteRollout]). */
    fun setFanoteFormat(on: Boolean) {
        // When it was switched on: an account undone (reverted) after that is not converted again by this device.
        if (on && !graph.fanoteEnabled()) updateDesk("fanote-format-since", System.currentTimeMillis().toString())
        updateDesk("fanote-format", if (on) "on" else "off")
        graph.scope.launch {
            graph.runFanoteRollout()
            withContext(Dispatchers.Main) { refreshTree() }
        }
    }

    fun updateDesk(key: String, value: String) {
        val next = deskSettings.value + (key to value)
        deskSettings.value = next
        graph.writeDesk(next)
        graph.deviceJournal.setting(key, value)
        if (key == "diagnostics-usage" || key == "diagnostics-logs") {
            graph.configureDiagnostics(next)
            diagnosticsTick()
        }
    }

    /** Stops the running AI request (the note stays unchanged). */
    fun cancelAi() {
        aiCancel?.cancel()
    }

    private var aiCancel: ch.fasrv.fanotes.desk.AiCancel? = null

    fun runAi(
        provider: String,
        baseUrl: String,
        modelName: String,
        apiKey: String,
        username: String,
        actions: List<String>,
        instruction: String,
    ) {
        if (aiBusy.value) return
        val note = open.value
        if (note == null) {
            aiStatus.value = "Öffne zuerst eine Notiz."
            return
        }
        val notes = flatNotes().filter { it.path != note.path }.map { it.name to it.path }
        val source = markdown.value
        val cancel = ch.fasrv.fanotes.desk.AiCancel()
        aiCancel = cancel
        aiBusy.value = true
        viewModelScope.launch {
            aiStatus.value = "Die Notiz wird bearbeitet…"
            try {
                val outcome = withContext(Dispatchers.IO) {
                    runCatching {
                        val job = ch.fasrv.fanotes.desk.prepareAiJob(
                            provider, baseUrl, modelName, actions, instruction, note.title, note.path, source, notes,
                        )
                        if (job.provider == "opencode") openCodeTransform(job, apiKey, username, note.title)
                        else {
                            val call = ch.fasrv.fanotes.desk.aiTransformCall(job, apiKey, username, stream = true)
                            val result = ch.fasrv.fanotes.desk.AiStreamClient().run(
                                call,
                                job.provider,
                                cancel,
                                onText = { text -> aiStatus.value = "Die Notiz wird bearbeitet… ${text.length} Zeichen" },
                                onStatus = { state ->
                                    if (state == "retrying") aiStatus.value = "Der Anbieter ist ausgelastet. Neuer Versuch …"
                                },
                            )
                            // A document cut off at the token limit would replace the note with a fragment.
                            if (result.truncated) throw ch.fasrv.fanotes.desk.AiProviderException(ch.fasrv.fanotes.desk.AiFailure.Truncated, job.provider)
                            ch.fasrv.fanotes.desk.unwrapAiMarkdown(result.text)
                        }
                    }
                }
                outcome.onSuccess { text ->
                    aiPreviewPath = note.path
                    aiPreviewSource = source
                    aiPreview.value = text
                    aiStatus.value = "Vorschau bereit."
                }.onFailure { error ->
                    aiStatus.value = ch.fasrv.fanotes.desk.aiErrorText(error, "Die Anfrage ist fehlgeschlagen.")
                }
            } finally {
                aiBusy.value = false
                aiCancel = null
            }
        }
    }

    /** Connection test and model list in one: the status line says what is wrong (server off, bad token, no model loaded ...). */
    fun loadAiModels(provider: String, baseUrl: String, apiKey: String, username: String) {
        viewModelScope.launch {
            aiStatus.value = "Verbindung wird geprüft…"
            aiConnection.value = "testing"
            val outcome = withContext(Dispatchers.IO) {
                runCatching {
                    val local = ch.fasrv.fanotes.desk.AI_PROVIDERS.firstOrNull { it.id == provider }?.local == true
                    val origin = if (local) {
                        ch.fasrv.fanotes.desk.localAiOrigin(baseUrl.ifBlank { ch.fasrv.fanotes.desk.defaultAiBaseUrl(provider) }, provider)
                    } else {
                        ""
                    }
                    val request = ch.fasrv.fanotes.desk.aiModelsGet(provider, origin, apiKey, username)
                    val body = try {
                        executeAiGet(request, provider)
                    } catch (error: ch.fasrv.fanotes.desk.AiProviderException) {
                        val fallback = ch.fasrv.fanotes.desk.aiModelsFallbackGet(provider, origin, apiKey, username)
                        if (fallback != null && error.failure == ch.fasrv.fanotes.desk.AiFailure.ModelMissing) executeAiGet(fallback, provider) else throw error
                    }
                    ch.fasrv.fanotes.desk.parseAiModels(provider, body)
                }
            }
            outcome.onSuccess { models ->
                aiModels.value = models
                val local = provider == "lmstudio" || provider == "ollama"
                val loaded = models.count { it.loaded }
                aiConnection.value = if (models.isEmpty()) "error" else if (local && loaded == 0) "idle" else "ready"
                aiStatus.value = when {
                    models.isEmpty() -> ch.fasrv.fanotes.desk.aiFailureText(ch.fasrv.fanotes.desk.AiFailure.NoModels, provider)
                    local && provider == "lmstudio" -> "Verbunden · ${models.size} Modelle, $loaded geladen"
                    else -> "Verbunden · ${models.size} Modelle"
                }
                // The saved model is gone: fall back to a loaded or the recommended one instead of failing on the next run.
                val saved = deskSettings.value["ai-$provider-model"].orEmpty()
                if (models.isNotEmpty() && models.none { it.key == saved }) {
                    val next = models.firstOrNull { it.loaded } ?: models.first()
                    updateDesk("ai-$provider-model", next.key)
                    if (saved.isNotBlank()) aiStatus.value = "Das gespeicherte Modell gibt es nicht mehr. Ein anderes wurde gewählt."
                }
            }.onFailure { error ->
                aiModels.value = emptyList()
                aiConnection.value = "error"
                aiStatus.value = ch.fasrv.fanotes.desk.aiErrorText(error, "Die Modellliste ist fehlgeschlagen.")
            }
        }
    }

    fun applyAiPreview() {
        val text = aiPreview.value ?: return
        if (aiPreviewPath != null && open.value?.path != aiPreviewPath) {
            aiPreview.value = null
            aiStatus.value = "Die Vorschau gehörte zu einer anderen Notiz und wurde verworfen."
            return
        }
        if (ch.fasrv.fanotes.desk.aiPreviewOutdated(aiPreviewSource, markdown.value)) {
            aiPreview.value = null
            aiStatus.value = "Die Notiz wurde geändert. Die Vorschau wurde verworfen."
            return
        }
        updateMarkdown(text)
        aiPreview.value = null
        aiStatus.value = "Die Notiz wurde übernommen."
    }

    /** One blocking provider call for the AI actions (the same transport as the whole-note flow). */
    fun runAiJob(job: ch.fasrv.fanotes.desk.AiJob, apiKey: String, username: String): String {
        if (job.provider == "opencode") {
            val headers = ch.fasrv.fanotes.desk.authHeaders("opencode", apiKey, username)
            val session = executeAi(ch.fasrv.fanotes.desk.AiCall("${job.origin}/session", headers, ch.fasrv.fanotes.desk.openCodeSessionBody("AI")))
            val id = (ch.fasrv.fanotes.json.parseJson(session) as? ch.fasrv.fanotes.json.JsonValue.Obj)?.string("id")
                ?: throw IllegalArgumentException("OpenCode konnte keine kurzlebige Sitzung erstellen.")
            val encoded = java.net.URLEncoder.encode(id, "UTF-8")
            return try {
                val message = executeAi(ch.fasrv.fanotes.desk.AiCall("${job.origin}/session/$encoded/message", headers,
                    ch.fasrv.fanotes.desk.openCodeMessageBody(job.model, job.prompt, job.system, job.picture)), job)
                ch.fasrv.fanotes.desk.aiReplyText("opencode", message)
            } finally {
                runCatching {
                    val delete = okhttp3.Request.Builder().url("${job.origin}/session/$encoded").delete()
                    headers.forEach { (name, value) -> delete.header(name, value) }
                    aiHttp().newCall(delete.build()).execute().close()
                }
            }
        }
        return ch.fasrv.fanotes.desk.aiReplyText(job.provider, executeAi(ch.fasrv.fanotes.desk.aiTransformCall(job, apiKey, username), job))
    }

    /** What the provider itself says about the model and pictures; null when it does not say. Nothing of the note is sent. */
    private fun aiReadsPictures(job: ch.fasrv.fanotes.desk.AiJob, apiKey: String, username: String): Boolean? = runCatching {
        if (job.provider == "openai") return ch.fasrv.fanotes.desk.openAiReadsPictures(job.model)
        if (job.provider == "ollama") return ch.fasrv.fanotes.desk.parseOllamaReadsPictures(executeAi(ch.fasrv.fanotes.desk.ollamaShowCall(job.origin, job.model, apiKey, username)))
        val body = executeAiGet(ch.fasrv.fanotes.desk.aiModelsGet(job.provider, job.origin, apiKey, username), job.provider)
        ch.fasrv.fanotes.desk.aiModelReadsPictures(job.provider, job.model, ch.fasrv.fanotes.desk.parseAiModels(job.provider, body))
    }.getOrNull()

    private fun executeAiGet(request: ch.fasrv.fanotes.desk.AiGet, provider: String): String {
        val builder = okhttp3.Request.Builder().url(request.url).get()
        request.headers.forEach { (name, value) -> builder.header(name, value) }
        val client = okhttp3.OkHttpClient.Builder()
            .connectTimeout(10, java.util.concurrent.TimeUnit.SECONDS)
            .readTimeout(20, java.util.concurrent.TimeUnit.SECONDS)
            .addInterceptor(ch.fasrv.fanotes.net.AiCleartextInterceptor { ch.fasrv.fanotes.desk.isLocalAiHost(it) }).addNetworkInterceptor(ch.fasrv.fanotes.net.AiCleartextInterceptor { ch.fasrv.fanotes.desk.isLocalAiHost(it) })
            .build()
        val response = try {
            client.newCall(builder.build()).execute()
        } catch (error: java.io.IOException) {
            val timedOut = error is java.net.SocketTimeoutException
            if (error.message.orEmpty().contains("CLEARTEXT", ignoreCase = true)) throw error
            throw ch.fasrv.fanotes.desk.AiProviderException(if (timedOut) ch.fasrv.fanotes.desk.AiFailure.Timeout else ch.fasrv.fanotes.desk.AiFailure.Unreachable, provider)
        }
        return response.use {
            val text = it.body?.string().orEmpty()
            if (!it.isSuccessful) {
                throw ch.fasrv.fanotes.desk.AiProviderException(ch.fasrv.fanotes.desk.classifyAiHttpFailure(it.code, text.take(300)), provider, it.code, text.take(300))
            }
            text
        }
    }

    /** [action]: the job of an AI action; it can be stopped, and its errors are sentences instead of status numbers. */
    private fun executeAi(call: ch.fasrv.fanotes.desk.AiCall, action: ch.fasrv.fanotes.desk.AiJob? = null): String {
        val builder = okhttp3.Request.Builder().url(call.url)
        call.headers.forEach { (name, value) -> builder.header(name, value) }
        builder.post(call.body.toByteArray().toRequestBody("application/json".toMediaType()))
        val request = aiHttp().newCall(builder.build())
        if (action != null) aiActionCall.set(request)
        val answer = try {
            request.execute()
        } catch (error: java.io.IOException) {
            if (action == null || request.isCanceled() || error.message.orEmpty().contains("CLEARTEXT", ignoreCase = true)) throw error
            throw ch.fasrv.fanotes.desk.AiProviderException(if (error is java.net.SocketTimeoutException) ch.fasrv.fanotes.desk.AiFailure.Timeout else ch.fasrv.fanotes.desk.AiFailure.Unreachable, action.provider)
        }
        return answer.use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful && action != null) {
                val detail = text.take(300)
                throw ch.fasrv.fanotes.desk.AiProviderException(ch.fasrv.fanotes.desk.classifyAiHttpFailure(response.code, detail, action.picture != null), action.provider, response.code, detail)
            }
            if (!response.isSuccessful) throw IllegalArgumentException("Der Anbieter antwortete mit HTTP ${response.code}.")
            text
        }
    }

    private fun openCodeTransform(job: ch.fasrv.fanotes.desk.AiJob, apiKey: String, username: String, title: String): String {
        val headers = ch.fasrv.fanotes.desk.authHeaders("opencode", apiKey, username)
        val session = executeAi(ch.fasrv.fanotes.desk.AiCall("${job.origin}/session", headers, ch.fasrv.fanotes.desk.openCodeSessionBody(title)))
        val id = (ch.fasrv.fanotes.json.parseJson(session) as? ch.fasrv.fanotes.json.JsonValue.Obj)?.string("id")
            ?: throw IllegalArgumentException("OpenCode konnte keine kurzlebige Sitzung erstellen.")
        val encoded = java.net.URLEncoder.encode(id, "UTF-8")
        return try {
            val message = executeAi(
                ch.fasrv.fanotes.desk.AiCall(
                    "${job.origin}/session/$encoded/message",
                    headers,
                    ch.fasrv.fanotes.desk.openCodeMessageBody(job.model, job.prompt),
                ),
            )
            ch.fasrv.fanotes.desk.aiReplyText("opencode", message)
        } finally {
            runCatching {
                val delete = okhttp3.Request.Builder().url("${job.origin}/session/$encoded").delete()
                headers.forEach { (name, value) -> delete.header(name, value) }
                aiHttp().newCall(delete.build()).execute().close()
            }
        }
    }

    private fun aiHttp(): okhttp3.OkHttpClient = okhttp3.OkHttpClient.Builder()
        .connectTimeout(20, java.util.concurrent.TimeUnit.SECONDS)
        .readTimeout(600, java.util.concurrent.TimeUnit.SECONDS)
        .writeTimeout(60, java.util.concurrent.TimeUnit.SECONDS)
        .addInterceptor(ch.fasrv.fanotes.net.AiCleartextInterceptor { ch.fasrv.fanotes.desk.isLocalAiHost(it) }).addNetworkInterceptor(ch.fasrv.fanotes.net.AiCleartextInterceptor { ch.fasrv.fanotes.desk.isLocalAiHost(it) })
        .build()

    /**
     * What a screen's in-memory copy of `Hausaufgaben.md` / `Kalender.md` was read from: the file text (null: not read)
     * and an epoch that moves whenever the copy is replaced from disk, so a queued save knows whether it was computed
     * from the file it finds.
     */
    private class ManagedCopy(val path: String) {
        var base: String? = null
        var epoch = 0
        /** The edit on the screen that is not in the file yet (see [writeManaged]). Nothing replaces the screen before it is saved. */
        var waiting: ManagedSave<*>? = null
        /** The last save made from the screen. The next one, made before the screen is replaced, holds its edit too. */
        var last: ManagedSave<*>? = null
        var retry: Job? = null
        var retryMs = MANAGED_RETRY_MS
        fun onlyOnScreen() = waiting?.let { it.kept == null } == true
    }

    /** One save of a screen's copy: [text] was computed from the file text [base]. */
    private class ManagedSave<T>(
        /** The folder that was open when the edit was made. It is written to no other. */
        val vault: String,
        val path: String,
        val title: String,
        var text: String,
        var base: String?,
        var epoch: Int,
        val load: (String) -> NoteMarkdownLoad<T>,
        /** Base, this text and the file as one. */
        val merge: (String?, String, String) -> String?,
        val unreadable: String,
        /** Where this edit lies in the app's storage while it is not in the file. */
        var kept: java.io.File? = null,
        /** Read back from the app's storage: the screen does not show it, so it holds no edit made there. */
        val restored: Boolean = false,
        /** Worked out from the files (a task's due date in the calendar), not typed: the next load works it out again. */
        val derived: Boolean = false,
    ) {
        /** Stored edits that [text] holds too. They go with it. */
        val older = ArrayList<java.io.File>()
        /** The save before, whose edit [text] holds too, and whether that one is in the file by now. */
        var builtOn: ManagedSave<*>? = null
        var landed = false

        /** What is new in [text] against the file: an edit the save before brought there is not somebody else's. */
        fun baseNow(): String? = generateSequence(builtOn) { it.builtOn }.firstOrNull { it.landed }?.text ?: base
    }
    private val homeworkCopy = ManagedCopy(ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH)
    private val calendarCopy = ManagedCopy(ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH)
    /** Held by every save and load of the two lists, and by a change of the folder ([switchVaultTo]). Taken before [saveMutex]. */
    private val managedNoteMutex = Mutex()
    /** Saves that wait for [managedNoteMutex] or run. */
    private var queuedListSaves = 0

    /** Another folder is open: its lists are other ones, and nothing on the screen may count as an edit of them. */
    private fun forgetLists() {
        homework.value = parseHomeworkMarkdown("")
        calendar.value = parseCalendarMarkdown("")
        for (copy in listOf(homeworkCopy, calendarCopy)) {
            // What waits lies in the storage of its own folder and is saved when that one is open again.
            copy.waiting = null
            copy.last = null
            copy.base = null
            copy.retry?.cancel()
            copy.retry = null
            copy.retryMs = MANAGED_RETRY_MS
            if (copy.epoch > 0) copy.epoch += 1
        }
    }

    private fun persistHomeworkNote(text: String, base: String? = homeworkCopy.base, epoch: Int = homeworkCopy.epoch) =
        persistManagedNote(homeworkSave(text, base, epoch))

    private fun homeworkSave(text: String, base: String?, epoch: Int, kept: java.io.File? = null, derived: Boolean = false) = ManagedSave(
        graph.vaultId,
        ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH,
        "Hausaufgaben",
        text,
        base,
        epoch,
        ::loadHomeworkMarkdown,
        { was, local, disk -> ch.fasrv.fanotes.desk.mergeHomeworkMarkdownText(was, local, disk) },
        HOMEWORK_UNREADABLE,
        kept,
        restored = kept != null,
        derived = derived,
    )

    /** [base]: the calendar text [text] was computed from; a fresh read passes its own text and epoch -1. */
    private fun persistCalendarNote(text: String, base: String? = calendarCopy.base, epoch: Int = calendarCopy.epoch) =
        persistManagedNote(calendarSave(text, base, epoch))

    private fun calendarSave(text: String, base: String?, epoch: Int, kept: java.io.File? = null, derived: Boolean = false) = ManagedSave(
        graph.vaultId,
        ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH,
        "Kalender",
        text,
        base,
        epoch,
        ::loadCalendarMarkdown,
        { was, local, disk -> ch.fasrv.fanotes.desk.mergeCalendarMarkdownText(was, local, disk) },
        CALENDAR_UNREADABLE,
        kept,
        restored = kept != null,
        derived = derived,
    )

    private fun persistManagedNote(save: ManagedSave<*>) {
        val copy = if (save.path == homeworkCopy.path) homeworkCopy else calendarCopy
        if (save.epoch == copy.epoch) {
            save.builtOn = copy.last?.takeIf { it.epoch == save.epoch }
            copy.last = save
        }
        queuedListSaves += 1
        viewModelScope.launch { managedNoteMutex.withLock { try { writeManaged(save) } finally { queuedListSaves -= 1 } } }
    }

    /**
     * Tries the edit that waits in [copy] again, then those the app's storage still holds from before it was ended. False while
     * the one on the screen still waits: the screen must not be replaced then. Under [managedNoteMutex].
     */
    private suspend fun saveWaiting(copy: ManagedCopy): Boolean {
        val waiting = copy.waiting
        if (waiting != null) writeManaged(waiting)
        if (copy.waiting != null) return false
        val vault = graph.vaultId
        for (edit in withContext(Dispatchers.IO) { graph.listEdits.waiting(vault, copy.path) }) {
            val save = if (copy === homeworkCopy) homeworkSave(edit.text, edit.base, -1, edit.file) else calendarSave(edit.text, edit.base, -1, edit.file)
            writeManaged(save)
        }
        return true
    }

    /** Whether the text of [save] holds the edit that waits in [copy]: only what the screen showed does. */
    private fun holdsWaiting(copy: ManagedCopy, save: ManagedSave<*>) = copy.waiting === save || (!save.restored && !save.derived)

    /** The edit [save] is in the file, or in a copy beside it: the app's storage lets go of it. */
    private suspend fun settled(copy: ManagedCopy, save: ManagedSave<*>) {
        val waited = copy.waiting?.takeIf { holdsWaiting(copy, save) }
        if (waited != null) copy.waiting = null
        copy.retryMs = MANAGED_RETRY_MS
        val files = listOfNotNull(save.kept, waited?.kept) + save.older + waited?.older.orEmpty()
        withContext(Dispatchers.IO) { files.forEach(graph.listEdits::done) }
    }

    /** Puts [save] into the app's storage. When that fails too (a full disk), it stays without and the next try does it again. */
    private suspend fun keepEdit(save: ManagedSave<*>) {
        if (save.kept != null) return
        val file = withContext(Dispatchers.IO) { runCatching { graph.listEdits.keep(save.vault, save.path, save.baseNow(), save.text) }.getOrNull() } ?: return
        save.kept = file
        val older = save.older.toList()
        save.older.clear()
        withContext(Dispatchers.IO) { older.forEach(graph.listEdits::done) }
    }

    /**
     * [save] is not in the file. It stays on the screen, which no reload replaces, and in the app's storage, and is tried again:
     * by every load, and after a while when [again]. [notice] is said once for each edit.
     */
    private suspend fun notSaved(copy: ManagedCopy, save: ManagedSave<*>, notice: String?, again: Boolean = true) {
        val before = copy.waiting
        val told = before === save || save.restored
        if (!told) message.value = notice
        if (save.derived) return
        if (!save.restored && before !== save) {
            // Marked before anything is written: a load that comes now finds it.
            copy.waiting = save
            if (before != null) save.older += listOfNotNull(before.kept) + before.older
        }
        keepEdit(save)
        if (save.kept == null && !told) {
            message.value = "${save.title}.md konnte nicht gespeichert werden. Deine Änderung steht nur auf dem Bildschirm. Schaffe Speicherplatz und lass FaNotes offen."
        }
        if (!again || copy.retry != null) return
        val wait = copy.retryMs
        copy.retryMs = (wait * 2).coerceAtMost(MANAGED_RETRY_MAX_MS)
        copy.retry = viewModelScope.launch {
            kotlinx.coroutines.delay(wait)
            copy.retry = null
            managedNoteMutex.withLock { saveWaiting(copy) }
        }
    }

    /**
     * Saves a screen's copy of a managed note, under [managedNoteMutex]. A file changed since the copy was read (sync, another
     * app) is never replaced by the stale copy (B-3): tasks and events are merged by id. Where that is not certain, the edit goes
     * into a conflict copy beside the list and the note is read again. A file that changes again before the write is merged
     * again. If that never ends, or the write fails, the edit stays on the screen as unsaved and in the app's own storage, and
     * is tried again later, also after a new start.
     */
    private suspend fun <T> writeManaged(save: ManagedSave<T>) {
        val homeworkFile = save.path == ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH
        val copy = if (homeworkFile) homeworkCopy else calendarCopy
        var unsaved: Pair<String, String?>? = null
        repeat(MANAGED_WRITE_TRIES) {
            // A folder change waits for every save ([switchVaultTo]), so this never happens; an edit is never put into another folder.
            if (save.vault != graph.vaultId) return if (save.derived) Unit else keepEdit(save)
            val disk = withContext(Dispatchers.IO) { managedText(save.path) }
            // Saves queue on the lock: one that ran before left the file as this copy's base, unless the copy was
            // replaced from disk meanwhile.
            val base = save.baseNow()
            val plan = if (save.epoch == copy.epoch && disk != null && disk == copy.base) {
                ch.fasrv.fanotes.desk.ManagedNoteWrite.Write(save.text)
            } else {
                ch.fasrv.fanotes.desk.planManagedNoteWrite(disk, base, save.text, save.load) { local, there -> save.merge(base, local, there) }
            }
            when (plan) {
                ch.fasrv.fanotes.desk.ManagedNoteWrite.Unreadable -> return notSaved(copy, save, save.unreadable, again = false)
                ch.fasrv.fanotes.desk.ManagedNoteWrite.Stale -> {
                    if (!save.derived) {
                        // Which side is right is not known: both are kept, as the sync does.
                        val beside = try {
                            withContext(Dispatchers.IO) { graph.store.keepListCopy(save.path, save.text) }
                        } catch (error: kotlinx.coroutines.CancellationException) {
                            throw error
                        } catch (error: Exception) {
                            return notSaved(copy, save, ch.fasrv.fanotes.desk.userVisibleFailure(error, SAVE_FAILED_NOTICE))
                        }
                        settled(copy, save)
                        message.value = "${save.title}.md wurde inzwischen anderswo geändert. Deine Version liegt in „${beside.substringAfterLast('/')}“."
                        graph.engine.notifyLocalChange()
                        refreshTree()
                    }
                    // An edit of the screen that still waits is not in this one: the screen keeps it.
                    if (copy.waiting != null) return
                    if (homeworkFile) homework.value = parseHomeworkMarkdown(disk.orEmpty())
                    else calendar.value = parseCalendarMarkdown(disk.orEmpty())
                    copy.base = disk
                    copy.epoch += 1
                    return
                }
                is ch.fasrv.fanotes.desk.ManagedNoteWrite.Write -> {
                    val written = try {
                        if (!persistSpecialNow(save.path, save.title, plan.text, read = disk)) {
                            unsaved = plan.text to disk
                            return@repeat
                        }
                        withContext(Dispatchers.IO) { managedText(save.path) }
                    } catch (error: kotlinx.coroutines.CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        showUnsaved(copy, save, plan.text, disk)
                        return notSaved(copy, save, ch.fasrv.fanotes.desk.userVisibleFailure(error, SAVE_FAILED_NOTICE))
                    }
                    settled(copy, save)
                    save.landed = true
                    save.builtOn = null
                    // What was saved is the base, not whatever lies there now: a sync may have written since, and the
                    // screen does not have its entries yet.
                    val kept = ch.fasrv.fanotes.desk.sameManagedText(written, plan.text)
                    copy.base = if (kept) written else plan.text
                    if (plan.text != save.text || save.epoch != copy.epoch) {
                        // Merged with entries from elsewhere, or read again meanwhile: the screen shows what was saved.
                        if (homeworkFile) homework.value = parseHomeworkMarkdown(plan.text) else calendar.value = parseCalendarMarkdown(plan.text)
                        copy.epoch += 1
                    }
                    if (!kept) if (homeworkFile) loadHomework() else loadCalendar()
                    return
                }
            }
        }
        unsaved?.let { (text, disk) -> showUnsaved(copy, save, text, disk) }
        notSaved(copy, save, "${save.title}.md wird gerade anderswo geändert. Deine Änderung ist noch nicht gespeichert; FaNotes versucht es gleich noch einmal.")
    }

    /**
     * [save] was made on the screen, but the screen was replaced since (the save before it was merged) and it cannot be written:
     * the screen gets its edit back, as [text], merged with what is in the file ([disk]).
     */
    private fun showUnsaved(copy: ManagedCopy, save: ManagedSave<*>, text: String, disk: String?) {
        if (save.restored || save.derived || save.epoch < 0 || save.epoch == copy.epoch) return
        if (copy === homeworkCopy) homework.value = parseHomeworkMarkdown(text) else calendar.value = parseCalendarMarkdown(text)
        copy.base = disk
        copy.epoch += 1
        save.text = text
        save.base = disk
        save.epoch = copy.epoch
        save.builtOn = null
        copy.last = save
    }

    /** The text of a task or calendar note, from its `.fanote` once the vault is converted (see [readManagedNoteText]). */
    private fun managedText(legacyPath: String): String? = ch.fasrv.fanotes.vault.readManagedNoteText(graph.vault, legacyPath)

    /** Writes the list [text] only while the file still has the text [read] (null: while there is none). False: nothing was written. */
    private suspend fun persistSpecialNow(path: String, title: String, text: String, read: String?): Boolean {
        // A PDF or page called like the list gives the name back first, renamed as the user would. If it cannot, nothing is saved.
        ch.fasrv.fanotes.vault.clearListName(path, look = { withContext(Dispatchers.IO) { ch.fasrv.fanotes.vault.noteInPlaceOfList(graph.vault, path) } }) { asked, name ->
            val (from, to) = relocating(asked) { graph.store.rename(it, name) }
            if (from != to) {
                moveReferences(from, to)
            }
        }
        val written = withContext(Dispatchers.IO) { graph.noteGate.holding(path) {
            // The last look and the write are one step under the lock that the sync takes for this list too.
            ch.fasrv.fanotes.vault.withListLocked(graph.fanoteWorkspace, path) {
                if (managedText(path) != read) return@withListLocked false
                val twin = ch.fasrv.fanotes.vault.fanoteTwinOf(path)
                // A new list is an archive from the start: its first entry goes straight into it too. In a working copy it
                // would be missing for every reader of the list until the next pack, and the next save would go over it.
                if (read == null && !graph.vault.exists(twin) && !graph.vault.exists(path)) graph.store.createMarkdown("", title)
                if (graph.vault.exists(twin)) {
                    // A converted note: its working copy (if open in the editor) is packed and `note.md` changes in one
                    // locked step, so no editor save lands in between.
                    ch.fasrv.fanotes.vault.writeManagedNoteClosing(graph.fanoteWorkspace, graph.vault, path, text, graph.fanoteGenerator(), isoNow(), graph.fanoteWritable())
                    graph.noteSaved(twin)
                } else {
                    val note = graph.store.readNote(path)
                    graph.store.save(note, note.document, text)
                }
                true
            }
        } }
        if (!written) return false
        graph.engine.notifyLocalChange()
        refreshTree()
        return true
    }

    val editorMenu = MutableStateFlow<String?>(null)
    val uiCatalogEpoch = MutableStateFlow(0)
    val glyphenWerkOpen = MutableStateFlow(false)
    val addonStoreOpen = MutableStateFlow(false)
    val installedAddons = MutableStateFlow<List<ch.fasrv.fanotes.desk.InstalledAddon>>(emptyList())
    val pendingExport = MutableStateFlow<ch.fasrv.fanotes.desk.DeskExport?>(null)

    /** Set by the open page: runs a pen-bar action there (the overflow's "Mittelpunkt"). Not state, only a hook. */
    var pageToolAction: ((String) -> Unit)? = null

    /** Closes the overflow and runs the pen-bar action [id] on the open page. */
    fun runPageTool(id: String) {
        openEditorMenu(null)
        pageToolAction?.invoke(id)
    }

    /** Opens or closes an editor panel. The task timer is not tied to a panel: it runs until it is stopped. */
    fun openEditorMenu(id: String?) {
        if (id == "study-tasks") refreshStudyDetection()
        if (editorMenu.value == "search" && id != "search") clearNoteSearch()
        // As in [showDestination]: a panel over the page ends typing in a text box.
        if (id != null) focusNoteTextField(null)
        editorMenu.value = id
    }

    /**
     * Every desktop command goes through [ch.fasrv.fanotes.desk.applyDesktopCommand].
     * The returned work is what the activity shares, reveals, or picks a file for.
     */
    fun performDesktopCommand(
        id: String,
        extras: ch.fasrv.fanotes.desk.CommandExtras = ch.fasrv.fanotes.desk.CommandExtras(),
    ): ch.fasrv.fanotes.desk.DeskWork {
        val before = captureDesk()
        if (deskSettings.value["stories-enabled"] != "on" && ch.fasrv.fanotes.desk.normalizeDesktopCommand(id) in STORY_COMMANDS) return before
        val after = ch.fasrv.fanotes.desk.applyDesktopCommand(before, id, extras)
        adoptDesktopCommand(ch.fasrv.fanotes.desk.normalizeDesktopCommand(id), before, after, extras)
        return after
    }

    private fun captureDesk(): ch.fasrv.fanotes.desk.DeskWork {
        val openPath = open.value?.path
        val notes = flatNotes().filter { it.kind != NoteKind.FOLDER }.map { node ->
            ch.fasrv.fanotes.desk.DeskNote(node.path, if (node.path == openPath) markdown.value else "")
        }
        val folders = mutableListOf<String>()
        fun walk(nodes: List<VaultNode>) {
            for (node in nodes) {
                if (node.kind != NoteKind.FOLDER) continue
                folders += node.path
                walk(node.children)
            }
        }
        walk(tree.value)
        return ch.fasrv.fanotes.desk.DeskWork(
            notes = notes,
            folders = folders,
            openPath = openPath,
            markdown = markdown.value,
            cursorLine = 0,
            destination = destination.value,
            penOpen = !showText.value,
            bookOpen = bookOpen.value,
            splitPath = splitPath.value,
            splitRows = effectiveSplitRows(),
            focus = deskSettings.value["focus"] == "on",
            sidebar = sidebarOpen.value,
            inspector = inspectorOpen.value,
            clipboard = "",
            linkPlacing = linkPlacing.value,
            textFieldPlacing = textFieldPlacing.value,
            tabs = openTabs.value,
            closedTabs = closedTabs.value,
            trail = noteTrail.value,
            pinned = pinnedTabs.value,
            glyphLabels = glyphSamples.value.map { it.label },
            installedAddons = installedAddons.value,
        )
    }

    private fun adoptDesktopCommand(
        id: String,
        before: ch.fasrv.fanotes.desk.DeskWork,
        after: ch.fasrv.fanotes.desk.DeskWork,
        extras: ch.fasrv.fanotes.desk.CommandExtras,
    ) {
        when (id) {
            "new-note" -> createNoteIn(defaultCreateFolder())
            "new-folder" -> createFolderIn("")
            "new-story" -> createStory(currentFolder())
            "import-story" -> importStory(currentFolder())
            "insert-note" -> noteInsert.open()
            "new-subfolder" -> createFolderIn(currentFolder())
            "note-here" -> createNoteIn(currentFolder())
            "save" -> saveFromShortcut()
            "search" -> showDestination("search")
            "drawing" -> if (showText.value == after.penOpen) togglePen()
            "note-link" -> requestPlaceLink()
            "text-field" -> armTextFieldPlacement(after)
            "subject-book" -> if (bookOpen.value != after.bookOpen) toggleBookView()
            "onenote-import" -> if (extras.onenoteBytes == null) requestOneNoteImport() else writeImportedNotes(before, after)
            "ai-assistant" -> openAi()
            "ai-select-area" -> startAiArea()
            "glyphenwerk" -> {
                glyphenWerkOpen.value = true
                val bytes = extras.glyphBytes
                if (bytes != null) importGlyphBytes(bytes)
            }
            "overview" -> showDestination("overview")
            "study" -> showDestination("study")
            "flashcards" -> showDestination("cards")
            "study-tasks" -> openStudyPanel("study-tasks")
            "study-marks" -> openStudyPanel("study-marks")
            "study-sort" -> insertStudyTemplate(ch.fasrv.fanotes.study.StudyKind.SORT)
            "study-term" -> insertStudyTemplate(ch.fasrv.fanotes.study.StudyKind.TERM)
            "study-key" -> insertStudyTemplate(ch.fasrv.fanotes.study.StudyKind.KEY)
            "study-map" -> insertStudyTemplate(ch.fasrv.fanotes.study.StudyKind.MAP)
            "study-plate" -> insertStudyTemplate(ch.fasrv.fanotes.study.StudyKind.PLATE)
            in ch.fasrv.fanotes.study.crypto.CRYPTO_COMMANDS.keys ->
                insertStudyTemplate(ch.fasrv.fanotes.study.StudyKind.CRYPTO, ch.fasrv.fanotes.study.crypto.CRYPTO_COMMANDS[id])
            "homework" -> showDestination("tasks")
            "calendar" -> showDestination("calendar")
            "duplicate-note" -> duplicateNote()
            "insert-date" -> insertDateStamp(false)
            "insert-date-time" -> insertDateStamp(true)
            "toggle-task" -> requestToggleTask()
            "export-latex" -> pendingExport.value = after.exports.lastOrNull()
            "history" -> openHistory()
            "quick-open" -> showPalette(notes = true)
            "nav-back" -> navigateHistory(-1)
            "nav-forward" -> navigateHistory(1)
            "reopen-tab" -> reopenClosedTab()
            "split" -> toggleSplit()
            "split-swap" -> swapSplit()
            "split-orientation" -> toggleSplitOrientation()
            "focus" -> if ((deskSettings.value["focus"] == "on") != after.focus) toggleFocusMode()
            "sidebar" -> setSidebarOpen(after.sidebar)
            "inspector" -> if (inspectorOpen.value != after.inspector) toggleInspector()
            "settings" -> openSettings(after.settingsSection)
            "sync-now" -> syncNow()
            "sync-settings" -> openSettings(after.settingsSection)
            "addon-store" -> {
                addonStoreOpen.value = true
                after.installedAddons.lastOrNull()?.let { rememberAddon(it) }
            }
            "bug-report" -> openBugReport()
            "work-requests" -> openWorkRequests()
            "trash" -> openTrash()
            "recovery-copies" -> openRecoveryCopies()
            "pin-tab" -> togglePinTab()
            "close-others" -> closeTabs("others")
            "close-right" -> closeTabs("right")
            "cycle-tab" -> cycleTabs(1)
            "text-hand" -> openTextHand()
            "notes" -> showDestination("notes")
            "books" -> showDestination("books")
            else -> if (id.startsWith("template-")) createFromTemplate(id.removePrefix("template-"))
        }
        val toast = ch.fasrv.fanotes.desk.userVisibleToast(after.message)
        if (toast != null) message.value = toast
    }

    fun importOneNoteBytes(bytes: ByteArray, displayName: String? = null) {
        val app = getApplication<Application>()
        viewModelScope.launch {
            val tools = withContext(Dispatchers.IO) { OneNoteToolCache.paths(app) }
            val before = captureDesk()
            val after = withContext(Dispatchers.IO) {
                ch.fasrv.fanotes.desk.applyDesktopCommand(
                    before,
                    "onenote-import",
                    ch.fasrv.fanotes.desk.CommandExtras(
                        onenoteBytes = bytes,
                        onenoteName = displayName,
                        one2htmlPath = tools?.first,
                        sevenZipPath = tools?.second,
                    ),
                )
            }
            writeImportedNotes(before, after)
            val toast = ch.fasrv.fanotes.desk.userVisibleToast(after.message)
            if (toast != null) message.value = toast
        }
    }

    private fun writeImportedNotes(before: ch.fasrv.fanotes.desk.DeskWork, after: ch.fasrv.fanotes.desk.DeskWork) {
        val created = after.notes.filter { note -> before.notes.none { it.path == note.path } }
        if (created.isEmpty()) return
        viewModelScope.launch {
            val opened = withContext(Dispatchers.IO) {
                created.map { note ->
                    val parent = note.path.substringBeforeLast('/', "")
                    val title = note.path.substringAfterLast('/').removeSuffix(".md")
                    val path = runCatching { graph.store.createMarkdown(parent, title) }.getOrElse {
                        graph.store.createUniqueMarkdown(parent, title)
                    }
                    val stored = graph.store.readNote(path)
                    graph.store.save(stored, stored.document, note.markdown)
                    path
                }
            }
            refreshTree()
            openPath(opened.first(), force = true)
            destination.value = "notes"
        }
    }

    fun installAddonManifest(json: String) {
        val addon = ch.fasrv.fanotes.desk.parseAddonInstall(json)
        if (addon == null) {
            message.value = "Das Add-on-Manifest ist ungültig."
            addonStoreOpen.value = true
            return
        }
        rememberAddon(addon)
        addonStoreOpen.value = true
    }

    private fun rememberAddon(addon: ch.fasrv.fanotes.desk.InstalledAddon) {
        installedAddons.value = installedAddons.value.filterNot { it.id == addon.id } + addon
    }

    fun syncLabel(): String = when (sync.value.status) {
        SyncStatus.SYNCING -> "Synchronisiert…"
        SyncStatus.IDLE -> "Synchron"
        SyncStatus.OFFLINE -> "Offline"
        SyncStatus.ERROR -> "Sync-Fehler"
        SyncStatus.SIGNED_OUT -> "Anmelden"
        else -> "Sync"
    }

    companion object {
        /** Where the tree is read. Tests swap in an immediate dispatcher, so a read finishes before the caller continues. */
        @androidx.annotation.VisibleForTesting
        internal var vaultIo: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.IO

        /** Where a note is read for the page: not where the tree is read, a note opens while the tree is still under way. */
        @androidx.annotation.VisibleForTesting
        internal var noteIo: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.IO

        /** For tests: the time the calendar's reminder line goes by. */
        @Volatile internal var reminderClock: () -> java.time.ZonedDateTime = java.time.ZonedDateTime::now
    }
}

private val FORBIDDEN_NAME_CHARACTERS = Regex("""[\\/:*?"<>|\u0000-\u001F\u007F]""")
private val RESERVED_NAME = Regex("^(?:con|prn|aux|nul|conin\\$|conout\\$|com[0-9¹²³]|lpt[0-9¹²³])$", RegexOption.IGNORE_CASE)

/** Why a note or folder cannot be called [raw], in the words of the desktop's `safeEntryName`; null when it can. */
internal fun treeNameRefusal(raw: String): String? {
    val name = raw.trim()
    if (name.isEmpty()) return "Der Name darf nicht leer sein."
    if (FORBIDDEN_NAME_CHARACTERS.containsMatchIn(name) || name.all { it == '.' || it == ' ' }) return "Dieser Name ist nicht erlaubt."
    // The vault keeps 120 characters of a name; a longer one would lose its end.
    if (name.length > 120) return "Dieser Name ist zu lang."
    if (name.startsWith(".")) return "Namen dürfen nicht mit einem Punkt beginnen, sonst wären sie unsichtbar."
    if (RESERVED_NAME.matches(name.substringBefore('.').trim())) return "Dieser Name ist nicht erlaubt."
    return null
}

internal val STORY_COMMANDS = setOf("new-story", "import-story")
