package ch.fasrv.fanotes.companion

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ch.fasrv.fanotes.desk.BoxPlace
import ch.fasrv.fanotes.desk.BoxSide
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.NoteTextFieldEditor
import ch.fasrv.fanotes.desk.NoteTextFieldSurface
import ch.fasrv.fanotes.desk.SheetFrame
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.desk.placedOn
import ch.fasrv.fanotes.desk.writeNoteTextFieldsAndTombstones
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.noteTextForSave
import ch.fasrv.fanotes.famd.textWithoutInkMarker
import ch.fasrv.fanotes.ink.PdfInkEditSetup
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.SectionEdit
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.famd.FamdTooLargeException
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.vault.NoteChangedOnDiskException
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.OpenNote
import ch.fasrv.fanotes.vault.inkRecordPaths
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.takeWhile

/**
 * Owns drafts and serialized writes across recomposition, rotation, and editor mode changes: the note's text, its ink
 * (on a Markdown sheet or on the pages of a PDF) and its text boxes. Every save goes through
 * [ch.fasrv.fanotes.vault.NoteStore.save] with the disk guard; the PDF file itself is never written.
 */
class NoteEditorController(private val graph: CompanionGraph, private val scope: CoroutineScope, openedPath: String,
    /** Runs before a note is parsed: frees the list caches so the parse has the most heap. */
    private val beforeParse: () -> Unit = {},
) : TextBoxHost, SectionHost {
    /** The note's file: [openedPath], or the archive a conversion has put it in since. */
    var path by mutableStateOf(openedPath); private set
    var note by mutableStateOf<OpenNote?>(null); private set
    var markdown by mutableStateOf(""); private set
    /** Counts finished loads: a reload replaces [markdown], so views holding their own copy of the text must resync. */
    var loadGeneration by mutableIntStateOf(0); private set
    var document by mutableStateOf<InkDocument?>(null); private set
    var session: InkSession? = null; private set
    var loading by mutableStateOf(true); private set
    /** Counts the "Reset zoom" taps of the ink sheet; the ink view compares it with the last one it served. */
    var zoomResets by mutableIntStateOf(0); private set
    fun resetInkZoom() { zoomResets++ }
    var error by mutableStateOf<String?>(null); private set
    /** The pen or the eraser is on the sheet (see [penDown]). */
    private var penOnSheet by mutableStateOf(false)
    private var errorAtPenDown by mutableStateOf<String?>(null)
    /** A save found the note changed elsewhere while the pen was down: it is read again once the pen is up. */
    private var reloadAfterPen = false
    /** What the banner above the sheet shows: while the pen is down it neither comes nor goes, or the sheet would move under the pen. */
    val bannerError: String? get() = if (penOnSheet) errorAtPenDown else error
    var saving by mutableStateOf(false); private set
    var dirty by mutableStateOf(false); private set
    var canUndo by mutableStateOf(false); private set
    var canRedo by mutableStateOf(false); private set
    /** A note whose handwriting is too large or still missing must stay unchanged: nothing is written from this screen. */
    /** Also a `.fanote` while this device may not write archives (the flag is off): it shows, but is not edited. */
    val readOnly: Boolean get() = note?.let { it.inkTooLarge || it.inkPending || it.inkHeld != null || (ch.fasrv.fanotes.vault.isFanotePath(it.path) && !graph.fanoteWritable()) } == true
    val isPdf: Boolean get() = note?.kind == NoteKind.PDF
    /** The text boxes as edited here (null until the note is read). */
    private var boxes: NoteTextFieldEditor? = null
    /** The boxes shown; a new list on every change, so Compose and the ink view redraw. */
    override var textFields by mutableStateOf<List<NoteTextField>>(emptyList()); private set
    override var selectedTextField by mutableStateOf<String?>(null); private set
    /** How the open PDF note is edited (page boxes, frame); null for a Markdown note or before the pages are measured. */
    var pdfSetup by mutableStateOf<PdfInkEditSetup?>(null); private set
    private var markdownSurface by mutableStateOf<NoteTextFieldSurface?>(null)
    override val textSurface: NoteTextFieldSurface?
        get() = pdfSetup?.let { NoteTextFieldSurface.pdf(it.pages, it.document.sourceWidth, it.document.sourceHeight, it.border) }
            ?: markdownSurface.takeIf { !isPdf }
    /** The `pdfFrame` marker the next save adds when the payload has none (decided as the desktop decides it). */
    private var markerToRecord: Int? = null
    /** Size of the sheet the boxes were last laid out on, so a grow of the sheet moves them with the paper. */
    private var sheetWidth = 0.0
    private var sheetHeight = 0.0
    private var sheetOriginX = 0.0
    private var sheetOriginY = 0.0
    private var revision = 0L
    private var savedRevision = 0L
    private val debounce = DebouncedSave(scope, now = android.os.SystemClock::elapsedRealtime) { save() }
    private val mutex = Mutex()
    private var protected = setOf(path, companionPath(path, ".famd"), companionPath(path, ".md"))
    /** This editor's own entry in the busy paths: other owners (the planner hold, another editor) never clear it. */
    private val busyOwner = "editor:" + java.util.UUID.randomUUID()
    /** Set once the screen is done with this editor (see [close]): it never loads or marks its note busy again. */
    private var closed = false
    /** The last save ended in an error: not one that still runs, nor a conflict, which has its own copy. */
    var saveFailed = false; private set
    /** Let go unsaved, its edits in a recovery copy (see [leaveInRecovery]): nothing is written for it any more. */
    private var abandoned = false
    /** The last save failed for the note's size: a recovery copy of it would be too large to open again. */
    private var overLimit = false
    /**
     * The recovery copy of one reading of the note (see [keepRecovery]): a file of its own, so that the copy of earlier
     * work that never reached its note is not written over. A save keeps hold of the one of the note it saves.
     */
    private class RecoveryCopy {
        /** Named when the first copy is needed. */
        var file: File? = null
        /** The edit the file holds, -1 while there is no file, and when it was written. */
        var revision = -1L
        var atMs = 0L
        /** Something of the note did not fit into the copy. */
        var partial = false
        /** The SHA-256 of the note's PDF, once read: every later copy of this reading names it from the start. */
        @Volatile var pdfHash: String? = null
        var hashing: Job? = null
    }
    private var recovery = RecoveryCopy()
    /** After [close]: a recovery copy of this note stays behind, to be shown in the list. */
    val leftACopy: Boolean get() = recovery.revision >= 0
    /** What the note holds as it was read, or as it was last stored: anything else on the page is an edit. */
    private class Content(val text: String, val ink: InkDocument, val boxes: List<NoteTextField>)
    private var stored: Content? = null
    /** The copy of late work that is being written (see [keepLateWork]). */
    private var lateCopy: Job? = null
    /** The recovery copy this reading writes to, if any: its note is open, so it is not lost work (see [RecoveryList]). */
    val openRecoveryFile: File? get() = recovery.file
    /** Runs on IO right before a save writes (tests make it fail as a full disk or memory would). */
    internal var beforeSave: () -> Unit = {}
    /** Runs on IO before the PDF of a note is hashed for its recovery copy (tests hold it there). */
    internal var beforePdfHash: () -> Unit = {}
    /** The hash job of this reading's copy, if one was started (tests wait for it). */
    internal val pdfHashJob: Job? get() = recovery.hashing

    // Section state is declared before `init`: load() resets it.
    /** Armed by the toolbar: the next tap on the sheet places a section or a subsection. */
    var sectionPlacing by mutableStateOf<SectionPlacing?>(null); private set
    /** Ids picked for a merge; null when not picking. */
    var sectionMergePicks by mutableStateOf<List<String>?>(null); private set
    /** The section whose menu is open. */
    var sectionMenu by mutableStateOf<String?>(null); private set
    /** The section whose title is being edited. */
    var sectionTitleEdit by mutableStateOf<String?>(null); private set
    /** The last thing a section action told the user (also sent to the app's notices). */
    var sectionNotice by mutableStateOf<String?>(null); private set
    /** Placed pictures of this handwriting note; a section edit moves them like ink. Valid once [sheetsReady]. */
    private var sheets: List<ch.fasrv.fanotes.desk.PlacedSheet> = emptyList()
    private var sheetsReady = false
    /** A sheet the text names has no record here yet: where it lies is unknown, so no section edit may move ink. */
    private var sheetMissing = false
    private var sheetsJob: Job? = null
    /**
     * Picture places moved by section edits and not yet in their records; later moves win. A place is written only
     * after the ink is saved, and stays here until that worked (see [writePlaces]).
     */
    private val pendingPlacements = LinkedHashMap<String, Pair<ch.fasrv.fanotes.desk.SheetImagePlacement, Double?>>()
    /** Each picture's place as its record holds it, as far as known: another one there was set by someone else. */
    private val recordPlaces = HashMap<String, ch.fasrv.fanotes.desk.SheetImagePlacement>()

    /** The text boxes of the page's undo steps; starts over with every loaded page. */
    private val pageSteps = PageSteps()
    /** The text box spans of the last section edit or guide, for one box list and sheet size (see sectionBoxSpans). */
    private var spanCache: Pair<Triple<List<NoteTextField>, Double, Double>, List<ch.fasrv.fanotes.ink.SheetTextBoxSpan>>? = null

    /** The page shows nothing of its handwriting, so nothing put on it is written. */
    private val OpenNote.withoutInk: Boolean get() = inkPending || inkTooLarge || inkHeld != null

    // Every field load() touches must be declared above this line: the load may run before the constructor ends.
    init {
        load()
        // Whose the handwriting beside a PDF is can change with any file of its name (FANOTE_FORMAT.md 11.6).
        scope.launch {
            // A long sync: a page that waits for a file of its name goes on once that is here.
            val arrived = graph.engine.state.map { it.progress?.done }.distinctUntilChanged().conflate()
                .filter { note?.inkHeld == ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING }.onEach { delay(500) }
            kotlinx.coroutines.flow.merge(graph.vaultChanges, graph.engine.state.map { it.status == ch.fasrv.fanotes.sync.SyncStatus.SYNCING }.distinctUntilChanged().map { }, arrived.map { })
                .takeWhile { !closed }.collect { lookAtPdfName() }
        }
    }

    /** Reads the PDF again when it gets its handwriting back, or has lost it to a note. Unsaved work stays: its save goes into a copy. */
    private suspend fun lookAtPdfName() {
        val shown = note ?: return
        if (loading || closed || shown.kind != NoteKind.PDF || ch.fasrv.fanotes.vault.isFanotePath(shown.path)) return
        val held = withContext(Dispatchers.IO) {
            // A page that shows its handwriting is asked by the files that are here, as its save does.
            runCatching { ch.fasrv.fanotes.vault.pdfInkHeld(graph.vault, shown.path, if (shown.inkHeld != null) graph.engine.awaitedPaths() else emptyList()) }.getOrDefault(shown.inkHeld)
        }
        if (held != shown.inkHeld && note === shown && !loading && !dirty && !saving && !penOnSheet) load()
    }

    fun load() {
        if (closed) return
        graph.busy.add(busyOwner, protected)
        loading = true; error = null
        sheetGone()
        resetSections()
        // Held from before the read until [busy] covers the note: the conversion does not replace its files in between.
        val hold = graph.noteGate.hold(protected)
        scope.launch {
            try {
                val loaded = withContext(Dispatchers.IO) {
                    hold.take()
                    // Converted while this waited, or since the list was read: the note has a new name.
                    val file = ch.fasrv.fanotes.vault.convertedPathOf(graph.vault, path) ?: path
                    check(graph.vault.exists(file)) { t(R.string.note_gone) }
                    beforeParse()
                    val bytes = graph.store.inkFileBytes(file)
                    val limit = graph.store.readLimit()
                    graph.store.readNote(file, limit).also {
                        graph.schulnetzLog.info("notes open id=${shortHash(file)} bytes=$bytes limit=$limit tooLarge=${it.inkTooLarge} ${heapSummary()}")
                    }
                }
                // Replaced while it was read: nothing is shown or held any more.
                if (closed) return@launch
                if (loaded.path != path && ch.fasrv.fanotes.vault.isFanotePath(loaded.path)) {
                    path = loaded.path
                    protected = setOf(path, companionPath(path, ".famd"), companionPath(path, ".md"))
                    graph.busy.set(busyOwner, protected)
                }
                note = loaded
                // Which PDF this is, read once in the background: a save never puts the ink beside another one.
                loaded.pdf?.let { pdf -> graph.scope.launch { runCatching { pdf.remember(graph.vault, loaded.path) } } }
                // Read anew: what an earlier reading could not save stays in its own copy.
                recovery = RecoveryCopy()
                // Remove only the ink marker, preserving worksheet markers and surrounding prose.
                markdown = textWithoutInkMarker(loaded.markdown)
                loadGeneration++
                session = InkSession(loaded.document).also { it.fixedSheet = loaded.kind == NoteKind.PDF }
                document = loaded.document
                pdfSetup = null
                markerToRecord = null
                boxes = NoteTextFieldEditor(loaded.payload).also { stored = Content(markdown, loaded.document, it.fields) }
                pageSteps.clear()
                // A new history: nothing of the page before can be undone.
                showHistory()
                showBoxes()
                selectedTextField = null
                rememberSheet(loaded.document)
                loadSectionSheets(loaded)
                protected = protected + loaded.inkRecordPaths()
                // The note's picture records are protected from the start: a section edit may move them at the next save.
                if (loaded.kind != NoteKind.PDF) protected = protected + loaded.worksheets.map { ".fanotes/worksheets/$it.json" }
                // Nothing is edited while the handwriting is missing or too large, so sync may replace the files meanwhile.
                if (loaded.withoutInk) graph.busy.clear(busyOwner) else graph.busy.set(busyOwner, protected)
            } catch (cancelled: CancellationException) {
                // Nothing was opened.
                graph.busy.clear(busyOwner)
                throw cancelled
            }
            catch (_: OutOfMemoryError) {
                // A huge file must not take the app down: say so and leave the note unchanged.
                graph.schulnetzLog.info("notes open out of memory id=${shortHash(path)} ${heapSummary()}")
                graph.busy.clear(busyOwner)
                error = t(R.string.too_large_for_memory)
            }
            catch (failure: Exception) {
                // Nothing was opened, so nothing is edited: sync may bring the note (back) meanwhile, so Retry can open it.
                graph.busy.clear(busyOwner)
                error = failure.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_open_note)
            }
            finally {
                hold.release()
                loading = false
            }
        }
    }
    /** The ink view reports the pen or eraser going down and up; a save may run in between. */
    fun penDown(down: Boolean) {
        if (down == penOnSheet) return
        if (down) errorAtPenDown = error
        penOnSheet = down
        if (!down && reloadAfterPen) {
            reloadAfterPen = false
            // A stroke that just ended is an edit: its own save keeps it in one more copy and then reads the note again.
            if (!dirty) load()
        }
    }

    /** The ink view went away, maybe in the middle of a gesture. */
    fun sheetGone() { penOnSheet = false; reloadAfterPen = false }

    /**
     * The ink view on screen; [close] ends a stroke that is still being drawn on it. Held weakly: a view that went away
     * had its gesture cancelled and draws nothing any more.
     */
    var sheet: CompanionInkView?
        get() = sheetView?.get()
        set(value) { if (sheetView?.get() !== value) sheetView = value?.let { java.lang.ref.WeakReference(it) } }
    private var sheetView: java.lang.ref.WeakReference<CompanionInkView>? = null

    /** A PDF note has no text of its own to edit: only its ink and text boxes are written. */
    fun editText(value: String) { if (isPdf) return; markdown = value; changed() }
    fun inkChanged() = inkChanged(drawn = true)

    private fun inkChanged(drawn: Boolean) {
        val next = session?.document
        // New strokes go to the account statistics (AccountStats.kt); undo and redo are not new work.
        val added = (next?.strokes?.size ?: 0) - (document?.strokes?.size ?: 0)
        if (drawn && added > 0) graph.accountStats.record(ch.fasrv.fanotes.desk.AccountActivity(path, strokes = added.toLong()))
        if (next != null && !isPdf) followSheetGrow(next)
        document = next
        // A fold or unfold (or its undo) hides or shows the boxes its body holds.
        showBoxes()
        showHistory()
        changed()
    }

    private fun rememberSheet(doc: InkDocument) {
        sheetWidth = doc.sourceWidth; sheetHeight = doc.sourceHeight; sheetOriginX = doc.originX; sheetOriginY = doc.originY
        markdownSurface = NoteTextFieldSurface.sheet(doc.sourceWidth, doc.sourceHeight)
    }

    /** The Markdown sheet grew under the pen: every text box keeps its place on the paper (as on the desktop). */
    private fun followSheetGrow(doc: InkDocument) {
        if (doc.sourceWidth == sheetWidth && doc.sourceHeight == sheetHeight && doc.originX == sheetOriginX && doc.originY == sheetOriginY) return
        val grew = doc.sourceWidth >= sheetWidth && doc.sourceHeight >= sheetHeight
        if (grew) boxes?.let { editor ->
            val before = stored?.takeIf { it.boxes === editor.fields }
            // A box folded away may lie below the short folded sheet: it keeps its place too, for the undo of the fold.
            val was = SheetFrame(sheetWidth, sheetHeight, sheetOriginX, sheetOriginY)
            val folded = ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds(doc).mapNotNull { id -> editor.field(id)?.let { it to BoxPlace.of(it, was) } }
            if (editor.afterGrow(sheetWidth, sheetHeight, doc.sourceWidth, doc.sourceHeight, (doc.originX - sheetOriginX).coerceAtLeast(0.0), (doc.originY - sheetOriginY).coerceAtLeast(0.0))) {
                editor.withBoxes(folded.mapNotNull { (box, place) -> editor.field(box.id)?.let { placedOn(it, place, SheetFrame(doc)) } })
                // The same boxes on a larger sheet are no edit.
                if (before != null) stored = Content(before.text, before.ink, editor.fields)
                showBoxes()
            }
        }
        rememberSheet(doc)
    }

    /**
     * Lays the open PDF note out for writing once every page size is known ([rendered], as PdfRenderer reports them,
     * with each page's own /Rotate). A blank note takes the desktop's sheet; nothing is written until the first edit.
     */
    fun preparePdf(rendered: List<PdfRenderedPage>, sidePagesExist: Boolean): PdfInkEditSetup? {
        val opened = note ?: return null
        val ink = session ?: return null
        if (opened.kind != NoteKind.PDF) return null
        pdfSetup?.let { return it }
        val setup = preparePdfInkEdit(ink.document, opened.payload, rendered, sidePagesExist)
        if (setup.document !== ink.document) {
            stored = stored?.let { if (it.ink === ink.document) Content(it.text, setup.document, it.boxes) else it }
            ink.replace(setup.document)
            ink.fixedSheet = true
            document = setup.document
        }
        markerToRecord = setup.markerToRecord
        pdfSetup = setup
        return setup
    }

    // ---- text boxes ------------------------------------------------------------------------------------------------

    private fun boxesChanged() {
        if (boxes == null) return
        session?.dropSetAsideRedo()
        showBoxes()
        showHistory()
        changed()
    }

    /**
     * [textFields] is what the views show and edit: every box except those a folded section holds (`hidden.textFields`,
     * as on the desktop), which are neither drawn nor hit until the section opens. The editor keeps them all and saves
     * them all. A box being edited that a fold takes away closes; its text is already stored.
     */
    private fun showBoxes() {
        val editor = boxes ?: return
        val doc = session?.document
        val folded = if (isPdf || doc == null || doc.extras["sections"] == null || editor.fields.isEmpty()) emptySet()
            else ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds(doc)
        textFields = if (folded.isEmpty()) editor.fields else editor.fields.filter { it.id !in folded }
        if (selectedTextField != null && selectedTextField in folded) selectedTextField = null
    }

    override fun selectTextField(id: String?) {
        val previous = selectedTextField
        if (previous == id) return
        selectedTextField = id
        // Leaving a box that stayed empty removes it again (desktop rule).
        val left = previous?.let { boxes?.field(it) }
        if (left != null && left.text.isBlank() && boxes?.delete(left.id) == true) boxesChanged()
    }

    override fun placeTextField(x: Double, y: Double) {
        if (readOnly) return
        val editor = boxes ?: return
        val surface = textSurface ?: return
        if (editor.full) { graph.notices.tryEmit(t(R.string.text_box_limit, ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_LIMIT)); return }
        val placed = editor.place(surface, x, y, TextBoxMemory.fontSize) ?: return
        boxesChanged()
        selectTextField(placed.id)
    }

    override fun moveTextField(id: String, point: NoteLinkPoint) {
        val surface = textSurface ?: return
        if (boxes?.move(id, point, surface) == true) boxesChanged()
    }

    override fun resizeTextField(id: String, width: Double) {
        if (boxes?.resize(id, width) == true) boxesChanged()
    }

    override fun toggleTextTask(id: String, line: Int) {
        if (boxes?.toggleTask(id, line) == true) boxesChanged()
    }

    fun setTextFieldText(id: String, text: String) {
        if (boxes?.setText(id, text) == true) boxesChanged()
    }

    /** The desktop toolbar: size (any size 10–48), colour ([setColor] with null: default ink) and bold. */
    fun restyleTextField(id: String, fontSize: Int? = null, setColor: Boolean = false, color: String? = null, bold: Boolean? = null) {
        if (boxes?.restyle(id, fontSize, setColor, color, bold) == true) {
            fontSize?.let { TextBoxMemory.fontSize = it }
            boxesChanged()
        }
    }

    fun deleteTextField(id: String) {
        if (selectedTextField == id) selectedTextField = null
        if (boxes?.delete(id) == true) boxesChanged()
    }

    // ---- handwriting sections ---------------------------------------------------------------------------------------

    /** Sections exist on a Markdown handwriting sheet only, and only where the note may be written. */
    override val sectionsEnabled: Boolean get() = !isPdf && !readOnly && session != null && note != null && !loading

    private fun resetSections() {
        sheetsJob?.cancel()
        sheets = emptyList(); sheetsReady = false; sheetMissing = false
        pendingPlacements.clear()
        recordPlaces.clear()
        sectionPlacing = null; sectionMergePicks = null; sectionMenu = null; sectionTitleEdit = null
    }

    private fun sectionSay(text: String) { sectionNotice = text; graph.notices.tryEmit(text) }

    /** Reads the note's placed pictures (worksheet records with a placement) off the main thread. */
    private fun loadSectionSheets(opened: OpenNote) {
        if (opened.kind == NoteKind.PDF || opened.worksheets.isEmpty()) { sheets = emptyList(); sheetsReady = true; sheetMissing = false; return }
        sheetsReady = false
        sheetsJob = scope.launch {
            var missing = false
            val read = withContext(Dispatchers.IO) {
                opened.worksheets.mapNotNull { id ->
                    val record = runCatching { graph.vault.read(".fanotes/worksheets/$id.json")?.decodeToString()?.let { ch.fasrv.fanotes.json.parseJson(it) } as? JsonValue.Obj }.getOrNull()
                    if (record == null) { missing = true; return@mapNotNull null }
                    val placement = ch.fasrv.fanotes.desk.readSheetPlacement(record) ?: return@mapNotNull null
                    ch.fasrv.fanotes.desk.PlacedSheet(id, placement, ch.fasrv.fanotes.desk.readSheetAspect(record))
                }
            }
            sheets = read.distinctBy { it.id }
            sheets.forEach { recordPlaces[it.id] = it.placement }
            sheetMissing = missing
            sheetsReady = true
        }
    }

    /** Before a section edit, an undo or a redo: what a hand still rubs out comes back, and the boxes lie on the sheet as it is now. */
    private fun settle() {
        sheet?.takeBackRubbing()
        // A dropped stroke may have grown the sheet at the bottom without a word.
        // What is saved is that sheet too.
        if (!isPdf) session?.document?.let { followSheetGrow(it); document = it }
    }

    /** The session an edit may run on, or null (with a notice when the pictures are still loading, or the note is read again). */
    private fun sectionSession(): InkSession? {
        settle()
        if (loading && session != null) sectionSay(t(R.string.note_changed_meanwhile))
        if (!sectionsEnabled) return null
        if (!sheetsReady || sheetMissing) {
            // Looked for again: it may have arrived meanwhile, and the next try then goes through.
            if (sheetsReady) note?.let(::loadSectionSheets)
            sectionSay(t(R.string.section_pictures_loading)); return null
        }
        return session
    }

    /**
     * A worksheet or a placed picture lies on this free page, also one whose file has not arrived yet. It keeps its place
     * from the page's corner, so the page must not grow at its top or its sides while ink is written.
     */
    fun hasSheet(): Boolean = !isPdf && (note?.worksheets?.isNotEmpty() == true || ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown(markdown).isNotEmpty())

    /**
     * Puts a section edit in place, as one undo step whatever it changed: ink, headers, a title, text boxes alone. Only when
     * it moves placed pictures it replaces the page (no undo: the pictures live in their own files and an ink undo cannot
     * put them back, as on the desktop); their new places are written to their worksheet records.
     */
    private fun applySection(ink: InkSession, edit: SectionEdit?, failure: String = t(R.string.section_not_available)): Boolean {
        if (edit == null) { sectionSay(failure); return false }
        // One undo step unless a picture is involved: its place lives in its own file and an ink undo could not put it
        // back (the desktop resets history for those edits too).
        val changes = ch.fasrv.fanotes.desk.sectionPictureChanges(sheets, edit.moves)
        val pictureFree = sheets.isEmpty() || (changes.isEmpty() && edit.hidden == ch.fasrv.fanotes.ink.hiddenSectionPictureIds(ink.document))
        // An edit that moved no ink leaves the very same stroke list in place: its step holds no stroke.
        val before = ink.document
        val next = if (edit.moves.isEmpty() && edit.document.sourceHeight == before.sourceHeight && edit.document.sourceWidth == before.sourceWidth &&
            edit.document.strokes.size == before.strokes.size && edit.document.strokes == before.strokes) edit.document.copy(strokes = before.strokes) else edit.document
        // Boxes keep their place on the paper through a change of the sheet size (a box without its own basis would
        // otherwise follow the sheet's height); then the edit's moves.
        val editor = boxes?.takeIf { !isPdf }
        val boxesBefore = editor?.fields
        if (editor != null) {
            val pins = if (next.sourceWidth != before.sourceWidth || next.sourceHeight != before.sourceHeight) pinnedBoxPlaces(editor.fields, before) else emptyMap()
            val moves = pins + edit.textBoxMoves
            if (moves.isNotEmpty()) editor.afterSectionMoves(moves, next.sourceWidth, next.sourceHeight)
        }
        if (pictureFree) ink.pageStep(next) else { ink.replace(next); pageSteps.clear() }
        if (editor != null && boxesBefore != null) {
            // Undo and redo of this step put the boxes back or move them again.
            if (pictureFree) pageSteps.add(ink.undoStamp, PageStep(pageSteps.now(before, boxesBefore), BoxSide.of(next, editor.fields), edit.turns), ink::holds)
            // The boxes are already on the new sheet: the sheet-grow rule must not move them a second time.
            rememberSheet(next)
        }
        if (changes.isNotEmpty()) {
            // The records are written only once the ink is safely saved (see saveLocked); later moves win.
            for ((id, place) in changes) pendingPlacements[id] = place to sheets.firstOrNull { it.id == id }?.aspect
            sheets = sheets.map { sheet -> changes[sheet.id]?.let { sheet.copy(placement = it) } ?: sheet }
        }
        inkChanged(drawn = false)
        return true
    }

    /**
     * Writes the picture places the saved ink moved; the ink must be on disk. A record that cannot be written keeps its
     * place pending for the next save, leaving the app or [close], and the user is told. False while one is left.
     * The places live in memory only: should the app be killed first, the pictures stay where their records have them.
     */
    private suspend fun writePlaces(places: Map<String, Pair<ch.fasrv.fanotes.desk.SheetImagePlacement, Double?>>): Boolean {
        if (places.isEmpty()) return true
        val known = HashMap(recordPlaces)
        val found = withContext(Dispatchers.IO) { writePlacements(places, known) }
        for ((id, entry) in places) {
            if (id !in found) continue
            val now = found[id]
            if (now == entry.first) {
                recordPlaces[id] = entry.first
                if (pendingPlacements[id] === entry) pendingPlacements.remove(id)
            } else {
                // The record is gone, or someone else placed the picture meanwhile: that stands, and ours is dropped.
                pendingPlacements.remove(id)
                if (now != null) {
                    recordPlaces[id] = now
                    sheets = sheets.map { if (it.id == id) it.copy(placement = now) else it }
                }
            }
        }
        if (found.isNotEmpty()) graph.engine.notifyLocalChange()
        val left = places.size - found.size
        if (left > 0) saveFailed = true
        if (left > 0) graph.schulnetzLog.info("notes save pictures failed id=${shortHash(path)} left=$left")
        error = if (left > 0) t(R.string.could_not_save_draft) else null
        return left == 0
    }

    /**
     * Same as the app's `writeSheetPlacements`: only the placement, the aspect and `updatedAt` of a record change.
     * Returns the place each handled record holds now (null: no readable record); one that failed is left out.
     */
    private fun writePlacements(
        places: Map<String, Pair<ch.fasrv.fanotes.desk.SheetImagePlacement, Double?>>,
        known: Map<String, ch.fasrv.fanotes.desk.SheetImagePlacement>,
    ): Map<String, ch.fasrv.fanotes.desk.SheetImagePlacement?> {
        val found = HashMap<String, ch.fasrv.fanotes.desk.SheetImagePlacement?>()
        for ((id, entry) in places) {
            try {
                val path = ".fanotes/worksheets/$id.json"
                val root = graph.vault.read(path)?.decodeToString()?.let { runCatching { ch.fasrv.fanotes.json.parseJson(it) }.getOrNull() } as? JsonValue.Obj
                val current = root?.let { ch.fasrv.fanotes.desk.readSheetPlacement(it) }
                if (root == null || (current != known[id] && current != entry.first)) { found[id] = current; continue }
                ch.fasrv.fanotes.desk.writeSheetPlacement(root, entry.first, ch.fasrv.fanotes.desk.readSheetAspect(root) ?: entry.second)
                root.put("updatedAt", ch.fasrv.fanotes.json.jsonString(ch.fasrv.fanotes.famd.isoNow()))
                graph.vault.write(path, root.stringify().encodeToByteArray())
                found[id] = entry.first
            }
            // Left out: it stays pending.
            catch (_: Exception) {}
            catch (_: OutOfMemoryError) {}
        }
        return found
    }

    /** True when the pictures are read (tests poll it). */
    val sectionWorkIdle: Boolean get() = sheetsReady

    fun beginSectionPlacing(nested: Boolean) {
        if (!sectionsEnabled) return
        sectionMergePicks = null; sectionMenu = null
        sectionPlacing = if (nested) SectionPlacing.SUB else SectionPlacing.TOP
        sectionSay(t(R.string.section_place_hint))
    }

    fun cancelSectionMode() {
        if (sectionPlacing != null) sectionSay(t(R.string.section_place_cancelled))
        sectionPlacing = null; sectionMergePicks = null
    }

    fun beginSectionMerge() {
        if (!sectionsEnabled) return
        sectionPlacing = null
        sectionMergePicks = emptyList()
        sectionSay(t(R.string.section_merge_hint))
    }

    fun closeSectionMenu() { sectionMenu = null }
    fun closeSectionTitle() { sectionTitleEdit = null }

    override fun placeSection(y: Double, nested: Boolean) {
        sectionPlacing = null
        val ink = sectionSession() ?: return
        if (!y.isFinite()) return
        if (nested) {
            if (applySection(ink, SectionOps.insertSubsection(ink.document, y, sheets, sectionBoxSpans(ink.document)), t(R.string.section_subsection_blocked))) sectionSay(t(R.string.section_place_done))
            return
        }
        if (SectionOps.insertBlocked(ink.document, y)) { sectionSay(t(R.string.section_place_blocked)); return }
        if (applySection(ink, SectionOps.insert(ink.document, y, sheets, sectionBoxSpans(ink.document)))) sectionSay(t(R.string.section_place_done))
    }

    override fun toggleSection(id: String) {
        val ink = sectionSession() ?: return
        applySection(ink, SectionOps.toggle(ink.document, id, sheets, sectionBoxSpans(ink.document)))
    }

    override fun openSectionMenu(id: String) { if (sectionsEnabled) sectionMenu = id }

    override fun editSectionTitle(id: String) { if (sectionsEnabled) sectionTitleEdit = id }

    /** Saves the typed title of [id] (empty clears it). Extras only: no ink and no picture moves. */
    fun setSectionTitle(id: String, title: String) {
        sectionTitleEdit = null
        val ink = sectionSession() ?: return
        // A save with nothing changed is no edit and no notice.
        val edit = SectionOps.setTitle(ink.document, id, title.trim()) ?: return
        applySection(ink, edit)
    }

    override fun toggleMergePick(id: String) {
        val picks = sectionMergePicks ?: return
        sectionMergePicks = if (id in picks) picks - id else picks + id
    }

    /** Merges the picked sections into the topmost one. */
    fun commitSectionMerge() {
        val picks = sectionMergePicks ?: return
        val ink = sectionSession() ?: return
        if (picks.size < 2) return
        if (takeBands(ink, SectionOps.merge(ink.document, picks, sheets, sectionBoxSpans(ink.document)))) sectionMergePicks = null
    }

    override fun resizeSectionBody(id: String, endY: Double) {
        val ink = sectionSession() ?: return
        applySection(ink, SectionOps.resizeBody(ink.document, id, endY, sheets, sectionBoxSpans(ink.document)))
    }

    override fun sectionResizeGuide(id: String, endY: Double): Double? {
        val ink = session ?: return null
        if (!sectionsEnabled || !sheetsReady) return null
        return SectionOps.resizeGuide(ink.document, id, endY, sheets, sectionBoxSpans(ink.document))
    }

    override fun setSectionEdges(id: String, left: Double, right: Double) {
        val ink = sectionSession() ?: return
        applySection(ink, SectionOps.setEdges(ink.document, id, left, right))
    }

    override fun dragSection(id: String, pointerY: Double, topY: Double) {
        val ink = sectionSession() ?: return
        // A drop that changes nothing (back on its own place) is no edit and no notice.
        val edit = SectionOps.drag(ink.document, id, pointerY, topY, sheets, sectionBoxSpans(ink.document)) ?: return
        applySection(ink, edit)
    }

    override fun sectionDragGuide(id: String, pointerY: Double, topY: Double): Double? {
        val ink = session ?: return null
        if (!sectionsEnabled) return null
        return SectionOps.dragGuide(ink.document, id, pointerY, topY)
    }

    /** "Abschnitt auflösen": the header goes, the ink stays on the page. */
    fun removeSection(id: String) {
        sectionMenu = null
        val ink = sectionSession() ?: return
        takeBands(ink, SectionOps.remove(ink.document, id, sheets, sectionBoxSpans(ink.document)))
    }

    /**
     * Dissolve and merge: every typed title that goes stays on the page as a text box, all in one undo step; no room for
     * those boxes, nothing changes.
     */
    private fun takeBands(ink: InkSession, edit: SectionEdit?): Boolean {
        if (edit == null) return applySection(ink, null)
        val before = ink.document
        val titles = SectionTitles.taken(before, edit.document, sheets, sectionBoxSpans(before))
        if (!roomForTitles(titles)) return false
        val generation = ink.generation
        if (!applySection(ink, edit)) return false
        val editor = boxes ?: return true
        val made = SectionTitles.place(editor, ink.document, titles).values
        if (made.isEmpty()) return true
        if (ink.generation == generation) pageSteps[ink.undoStamp]?.let { step ->
            val frame = SheetFrame(ink.document)
            step.after = BoxSide.of(ink.document, editor.fields)
            step.made = made.map { PageStep.Made(it, BoxPlace.of(it, frame)) }
        }
        boxesChanged()
        return true
    }

    private fun roomForTitles(titles: List<SectionTitle>): Boolean {
        if (titles.isEmpty() || boxes?.let { SectionTitles.fits(it, titles) } == true) return true
        sectionSay(t(R.string.section_title_no_room, ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_LIMIT))
        return false
    }

    /** The undo and redo buttons. */
    private fun showHistory() {
        canUndo = session?.canUndo == true
        // While a hand rubs, the redo is set aside; a tap on it takes the rubbing back first (see [settle]), so it goes through.
        canRedo = session?.let { it.canRedo || (it.redoSetAside && sheet?.handRubs == true) } == true
    }

    /** Menu entry "Insert subsection here": arms placing for a subsection. */
    @Suppress("UNUSED_PARAMETER")
    fun insertSubsectionIn(id: String) {
        sectionMenu = null
        beginSectionPlacing(nested = true)
    }

    /**
     * A body written past its end grows (desktop planBodyRoom). Called by the ink view only after the pen finished a
     * stroke: an erase that splits strokes, an undo or a redo never makes room.
     */
    fun penStrokeDone(stroke: ch.fasrv.fanotes.ink.InkStroke) {
        if (!sectionsEnabled || !sheetsReady || sheetMissing) return
        val ink = session ?: return
        if (ink.document.extras["sections"] == null) return
        val index = ink.document.strokes.indexOfLast { it === stroke }
        if (index < 0) return
        val edit = SectionOps.bodyRoom(ink.document, index, sheets, sectionBoxSpans(ink.document)) ?: return
        applySection(ink, edit)
    }
    /** One order for everything: the ink session's steps. What else a step changed ([pageSteps]) goes back with it. */
    fun undo() {
        settle()
        // The hand gone, a note that changed on disk may be read again now.
        val ink = session?.takeUnless { loading } ?: return
        val from = ink.document
        val step = pageSteps[ink.undoStamp]
        if (ink.undo()) followStep(step, from, ink.document, back = true)
    }

    fun redo() {
        settle()
        val ink = session?.takeUnless { loading } ?: return
        val from = ink.document
        if (!ink.redo()) return
        val step = pageSteps[ink.undoStamp]
        val editor = boxes
        // The bands stay while a title has no place to go. Deleting a box makes room and keeps the redo, so the strokes
        // behind this step are not lost to it.
        if (step != null && editor != null && editor.fields.size + step.made.count { editor.field(it.id) == null } > ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_LIMIT) {
            ink.undo()
            sectionSay(t(R.string.section_title_no_room, ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_LIMIT))
            return
        }
        followStep(step, from, ink.document, back = false)
    }

    /**
     * The ink went from the page [from] to [to]: the text boxes go along. Only their places; what is typed in them stays. A box
     * the step made for a title goes with an undo while nobody has touched it (any other stays, and its title then stands
     * twice), and a redo brings the very same box back, so that the steps after it still know it.
     */
    private fun followStep(step: PageStep?, from: InkDocument, to: InkDocument, back: Boolean) {
        val editor = boxes?.takeIf { !isPdf }
        if (editor != null) {
            val left = SheetFrame(from)
            val frame = SheetFrame(to)
            val now = editor.fields
            var spare = emptyList<String>()
            if (step == null) {
                if (left != frame) editor.withBoxes(now.map { placedOn(it, BoxPlace.of(it, left), frame) })
            } else if (back) {
                spare = step.made.filter { made -> editor.field(made.id)?.let { made.untouched(it, left) } == true }.map { it.id }
                val side = pageSteps.now(from, now)
                val places = step.boxes(now, side, back = true, to)
                step.made = step.made.map { made -> editor.field(made.id)?.let { made.seen(it, left) } ?: made }
                step.after = side
                editor.withBoxes(places.fields)
                // A box dragged out of the section this folds again is not folded away with it; one that goes now is nowhere.
                session?.updateDocument(ch.fasrv.fanotes.ink.withFolded(to, places.folds - spare.toSet(), emptyMap()))
                spare.forEach { if (selectedTextField == it) selectedTextField = null; editor.delete(it) }
                step.before = places.side
                pageSteps.left(places.side)
            } else {
                val side = pageSteps.now(from, now)
                val places = step.boxes(now, side, back = false, to)
                step.before = side
                editor.withBoxes(places.fields)
                session?.updateDocument(ch.fasrv.fanotes.ink.withFolded(to, places.folds, emptyMap()))
                for (made in step.made) editor.putBack(placedOn(made.last, made.place, frame))
                step.after = BoxSide.of(session?.document ?: to, editor.fields, places.side)
                pageSteps.left(step.after)
            }
            // The boxes are on this sheet already: the sheet-grow rule must not move them again.
            rememberSheet(to)
        }
        inkChanged(drawn = false)
    }

    /**
     * The sheet's text boxes as a section edit takes them: top and bottom edge in paper widths, with the height each
     * box is drawn with here (wrapped lines included). None on a PDF note. Folded boxes are given too; the edit skips them.
     */
    private fun sectionBoxSpans(document: InkDocument): List<ch.fasrv.fanotes.ink.SheetTextBoxSpan> {
        if (isPdf) return emptyList()
        val fields = boxes?.fields.orEmpty()
        if (fields.isEmpty()) return emptyList()
        // The height bar asks on every frame of a drag: measured once per box list and sheet size.
        spanCache?.let { (key, spans) -> if (key.first === fields && key.second == document.sourceWidth && key.third == document.sourceHeight) return spans }
        val surface = NoteTextFieldSurface.sheet(document.sourceWidth, document.sourceHeight)
        val painter = TextBoxPainter()
        val spans = ch.fasrv.fanotes.desk.sectionTextBoxSpans(fields, document.sourceWidth, document.sourceHeight) { field ->
            surface.box(field)?.let { box ->
                painter.layout(field, box.width.toFloat(), box.fontPx.toFloat(), (ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_MIN_HEIGHT_EM * box.fontPx).toFloat()).height.toDouble()
            }
        }
        spanCache = Triple(fields, document.sourceWidth, document.sourceHeight) to spans
        return spans
    }

    /** Every sheet box's place now, in paper widths of [document]: kept as it is when the sheet changes size. */
    private fun pinnedBoxPlaces(fields: List<NoteTextField>, document: InkDocument): Map<String, Double> {
        if (!(document.sourceWidth > 0.0)) return emptyMap()
        return fields.filter { !it.side && it.aspect == null }.associate { it.id to ch.fasrv.fanotes.desk.noteTextFieldTopPx(it, document.sourceWidth, document.sourceHeight) / document.sourceWidth }
    }
    private fun changed() {
        if (readOnly) { keepLateWork(); return }
        revision++; dirty = true; error = null
        debounce.schedule()
    }

    /** The page holds nothing that is not in [known]. A sheet that only grew is the same page: its strokes keep their points. */
    private fun nothingNew(known: Content, now: Content): Boolean {
        val a = known.ink
        val b = now.ink
        fun written(boxes: List<NoteTextField>) = boxes.filter { it.text.isNotBlank() }
        if (known.text != now.text || ch.fasrv.fanotes.desk.noteTextFieldsDiffer(written(known.boxes), written(now.boxes))) return false
        if (a === b) return true
        if (a.strokes.size != b.strokes.size || (a.extras !== b.extras && a.extras.stringify() != b.extras.stringify())) return false
        val grown = a.sourceWidth != b.sourceWidth || a.sourceHeight != b.sourceHeight || a.originX != b.originX || a.originY != b.originY
        return a.strokes.indices.all { index ->
            val old = a.strokes[index]
            val new = b.strokes[index]
            old === new || if (!grown) old == new else old.pointCount == new.pointCount && old.color == new.color && old.baseWidth == new.baseWidth &&
                (0 until old.pointCount).all { old.t(it) == new.t(it) && old.pressure(it) == new.pressure(it) }
        }
    }

    /**
     * The note may not be written any more since the pen came down (`.fanote` was switched off or the account's was undone):
     * what was on its way goes into a recovery copy, not into the note, and no save is tried that would only be refused.
     * Until the copy is whole the work counts as unsaved; should it fail, that stays so, as after any failed save.
     */
    private fun keepLateWork() {
        val opened = note ?: return
        if (opened.withoutInk) return
        val now = Content(markdown, document ?: return, boxes?.fields.orEmpty())
        // Earlier work is still unsaved: its save, and the copy made when that is refused, holds this too.
        if (dirty && lateCopy?.isActive != true) { revision++; debounce.schedule(); return }
        // A call without an edit: a text field that syncs, a sheet that grew.
        if (!dirty && stored?.let { nothingNew(it, now) } == true) return
        revision++; dirty = true
        // The pictures stay where the note on disk has them.
        pendingPlacements.clear()
        val target = revision
        val copy = recovery
        val data = recoveryData(opened, dataPatch(boxes, now.boxes, markerToRecord))
        // Undispatched: it is in the queue of saves before anything that comes after the edit, such as [close].
        lateCopy = scope.launch(NonCancellable, CoroutineStart.UNDISPATCHED) {
            mutex.withLock {
                copy.atMs = 0L
                keepRecovery(copy, opened, now.text, now.ink, data, target)
                // Something newer has its own copy or save, which tells how it went.
                if (revision != target) return@withLock
                if (copy.revision == target && !copy.partial) { savedRevision = target; dirty = false; stored = now }
                else { saveFailed = true; error = t(R.string.could_not_save_draft) }
            }
        }
    }

    /** What a save changes of the note's data beside the ink: the boxes, tombstones and frame marker as this device has them. */
    private fun dataPatch(editor: NoteTextFieldEditor?, sentBoxes: List<ch.fasrv.fanotes.desk.NoteTextField>, marker: Int?): (JsonValue.Obj) -> Unit = { payload ->
        if (editor != null) {
            val written = writeNoteTextFieldsAndTombstones(payload, sentBoxes, editor.tombstones)
            payload.put("textFields", written.fields["textFields"])
            payload.put("textFieldTombstones", written.fields["textFieldTombstones"])
        }
        if (marker != null && payload.double("pdfFrame") == null) payload.put("pdfFrame", jsonNumber(marker.toDouble()))
    }

    /**
     * The note's data for a recovery copy, as a save would write it. Should that fail, the boxes alone, or none of it;
     * the second value is true only for all of it.
     */
    private fun recoveryData(opened: OpenNote, patch: (JsonValue.Obj) -> Unit): () -> Pair<JsonValue.Obj?, Boolean> = {
        fun patched(from: JsonValue.Obj?) = JsonValue.Obj().also { next ->
            from?.fields?.forEach { (key, value) -> if (key != "ink") next.fields[key] = value }
            patch(next)
            ch.fasrv.fanotes.desk.keepStoredTextFieldItems(next, opened.payload.array("textFields"))
        }
        runCatching { patched(opened.payload) to true }.recoverCatching { patched(null) to false }.getOrDefault(null to false)
    }

    /** Saves now; a `.fanote`'s working copy is then packed into its archive (the app may be left or killed next). */
    fun flush() {
        debounce.cancel()
        scope.launch {
            // The app may be left and killed: a save that fails now keeps its copy without waiting.
            save(urgent = true)
            if (ch.fasrv.fanotes.vault.isFanotePath(path)) graph.scope.launch { graph.packFanotes() }
        }
    }
    /** Never cancelled half way: the write on IO would finish anyway, and its new disk stamp must be kept (see [DebouncedSave]). */
    suspend fun save(urgent: Boolean = false): Boolean = withContext(NonCancellable) { saveLocked(urgent) }

    /** [urgent]: a failure stores the recovery copy now, not at the latest half a minute after the last one. */
    private suspend fun saveLocked(urgent: Boolean): Boolean = mutex.withLock {
        if (abandoned) return@withLock true
        saveFailed = false
        overLimit = false
        val opened = note ?: return@withLock !loading
        // The ink is on disk; only picture places may still be missing from their records.
        if (savedRevision == revision) return@withLock writePlaces(LinkedHashMap(pendingPlacements))
        // Never write a sidecar for a note whose handwriting has not arrived (see OpenNote.inkPending).
        if (opened.withoutInk) return@withLock true
        val target = revision
        val copy = recovery
        // Only now, behind a save that was still running: that one cannot start the half minute anew in between.
        if (urgent) copy.atMs = 0L
        val ink = document ?: return@withLock false
        val text = markdown
        val stored = noteTextForSave(opened.markdown, text)
        val editor = boxes
        val sentBoxes = editor?.fields.orEmpty()
        val base = editor?.base
        val marker = markerToRecord
        // The boxes, tombstones and frame marker as this device has them; the note as read stays the disk-check baseline.
        val patch = dataPatch(editor, sentBoxes, marker)
        val data = recoveryData(opened, patch)
        suspend fun keep() = keepRecovery(copy, opened, text, ink, data, target)
        // Only a real edit that removes the prose, the strokes and the boxes may replace a note with a blank file.
        if (!noteBlank(opened.markdown, opened.document, parseNoteTextFields(opened.payload.array("textFields"))) && noteBlank(text, ink, sentBoxes)) rememberCleared(opened)
        else ch.fasrv.fanotes.sync.clearedSyncPaths(opened.path).forEach(graph.engine::markEdited)
        saving = true
        try {
            // guardDisk: a version written meanwhile by another device is never overwritten (see NoteStore.save).
            val places = LinkedHashMap(pendingPlacements)
            val saved = debounce.write {
                withContext(Dispatchers.IO) {
                    beforeSave()
                    graph.store.save(opened, ink, stored, textFieldBase = base, guardDisk = true, payloadPatch = patch).also {
                        graph.engine.notifyLocalChange()
                    }
                }
            }
            // The first save with ink ends the text with the marker's own newline, which reading takes off again.
            note = if (noteInkId(stored) == null && noteInkId(saved.markdown) != null) saved.copy(markdown = saved.markdown.removeSuffix("\n")) else saved
            if (editor != null) {
                editor.saved(sentBoxes, saved.payload)
                showBoxes()
                if (selectedTextField != null && editor.field(selectedTextField!!) == null) selectedTextField = null
            }
            this.stored = Content(text, ink, editor?.fields.orEmpty())
            if (marker != null) markerToRecord = null
            savedRevision = target
            dirty = revision != target
            error = null
            dropRecovery(copy)
            // Only now the pictures the ink moved: the note with its new disk stamp is kept whether or not they can be written.
            writePlaces(places)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (changed: NoteChangedOnDiskException) {
            // The edit is in the conflict copy; the note shows the version on disk again.
            graph.schulnetzLog.info("notes save conflict id=${shortHash(opened.path)}")
            // The picture places belong to the edit that went to the conflict copy: the records stay as they are.
            pendingPlacements.clear()
            graph.engine.notifyLocalChange()
            graph.vaultChanges.tryEmit(Unit)
            graph.notices.tryEmit(t(R.string.note_changed_elsewhere, changed.conflictPath.substringAfterLast('/')))
            // The conflict copy holds this edit with its ink, text and boxes, all that an older recovery copy can hold.
            if (withContext(Dispatchers.IO) { runCatching { graph.vault.exists(changed.conflictPath) }.getOrDefault(false) }) dropRecovery(copy)
            // Strokes made while this save ran are not in that copy: the pending save stores them as one more copy first.
            if (revision == target) {
                savedRevision = revision
                dirty = false
                this.stored = Content(text, ink, sentBoxes)
                // Reading again rebuilds the sheet: a stroke under the pen would be gone.
                if (penOnSheet) reloadAfterPen = true else load()
            }
            false
        }
        // Nothing was written: the edit stays open here, and a copy of it goes to the app's own storage (not the vault),
        // so closing or losing the app does not lose it either.
        catch (_: FamdTooLargeException) { error = t(R.string.note_too_large_to_save); saveFailed = true; overLimit = true; keep(); false }
        catch (_: JsonLimitException) { error = t(R.string.note_too_large_to_save); saveFailed = true; overLimit = true; keep(); false }
        catch (_: OutOfMemoryError) { error = t(R.string.too_large_for_memory); saveFailed = true; overLimit = true; keep(); false }
        catch (failure: Exception) { error = failure.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_save_draft); saveFailed = true; keep(); false }
        finally { saving = false }
    }

    /** At most every 30 seconds while editing, so a large page is not rewritten on every stroke. */
    private suspend fun keepRecovery(copy: RecoveryCopy, opened: OpenNote, text: String, ink: InkDocument, data: () -> Pair<JsonValue.Obj?, Boolean>, target: Long) {
        val path = opened.path
        val now = System.currentTimeMillis()
        if (target == copy.revision || (copy.revision >= 0 && now - copy.atMs < 30_000)) return
        try {
            val file = copy.file ?: graph.noteRecovery.newFile(path).also { copy.file = it }
            val (payload, complete) = data()
            var partial = !complete
            // Which note this is: the path alone may name another one by the time the copy is opened.
            val mark = ch.fasrv.fanotes.vault.NoteMark.of(opened, copy.pdfHash)
            withContext(Dispatchers.IO) { graph.noteRecovery.write(path, text, ink, ch.fasrv.fanotes.famd.isoNow(now), payload, file, mark) { partial = true } }
            copy.revision = target
            copy.partial = partial
            copy.atMs = now
            if (mark.isPdf && mark.hash == null) addPdfHash(copy, opened, file)
            graph.schulnetzLog.info("notes save failed id=${shortHash(path)} recovery=kept partial=$partial")
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Throwable) {
            graph.schulnetzLog.info("notes save failed id=${shortHash(path)} recovery=failed")
        }
    }

    /**
     * Which PDF the ink belongs to. The copy is whole already and nothing waits for this: not the save, not [close].
     * On the graph's scope, so it still comes when the screen is gone. A copy deleted meanwhile is not made anew.
     */
    private fun addPdfHash(copy: RecoveryCopy, opened: OpenNote, file: File) {
        val earlier = copy.hashing
        copy.hashing = graph.scope.launch {
            earlier?.join()
            // Without the hash the copy is still restored by the date of its note, so a failure here is let go.
            runCatching {
                var hash = copy.pdfHash
                if (hash == null) {
                    beforePdfHash()
                    hash = ch.fasrv.fanotes.vault.notePdfHash(graph.vault, opened) ?: return@launch
                    copy.pdfHash = hash
                }
                graph.noteRecovery.addPdfHash(file, hash)
            }
        }
    }

    /** The work is in the vault: the copy of this reading goes, and only that one. */
    private suspend fun dropRecovery(copy: RecoveryCopy) {
        if (copy.revision < 0) return
        val own = copy.file ?: return
        copy.revision = -1L
        withContext(Dispatchers.IO) { own.delete() }
    }
    private fun rememberCleared(opened: OpenNote) {
        ch.fasrv.fanotes.sync.clearedSyncPaths(opened.path).forEach(graph.engine::markCleared)
    }

    private fun noteBlank(text: String, document: InkDocument, fields: List<NoteTextField>): Boolean =
        ch.fasrv.fanotes.sync.noteIsBlank(text, document, fields)

    /**
     * Saves and lets the note go; false keeps the editor. [replaced]: another note takes its place, so a load that still
     * runs is given up (there is nothing to save yet).
     */
    suspend fun close(replaced: Boolean = false): Boolean {
        debounce.cancel()
        if (loading) {
            if (dirty || !(replaced || closed)) return false
        } else {
            // The pen may still be down (a notification tapped, a new note arriving): what it drew belongs to this note.
            sheet?.finishStroke()
            selectTextField(null)
            // Repeat if input changed while the IO save was in flight.
            // A refused edit is kept in app storage even when it changed less than 30 seconds ago.
            do {
                // Late work that is still being copied is neither saved nor refused yet.
                while (lateCopy?.isActive == true) lateCopy?.join()
                if (!save(urgent = true)) return false
            } while (dirty && note?.withoutInk != true)
        }
        closed = true
        graph.busy.clear(busyOwner)
        return true
    }

    /**
     * Lets a note go that cannot be saved, so that a sign-in or the user need not wait for it. Only when every edit of it
     * is in a recovery copy that was written completely; the copy is restored by the user alone, never by itself.
     */
    suspend fun leaveInRecovery(): Boolean = mutex.withLock {
        if (!wholeInRecovery()) return@withLock false
        debounce.cancel()
        abandoned = true
        closed = true
        graph.busy.clear(busyOwner)
        true
    }

    /** [leaveInRecovery] would let the note go now. */
    suspend fun canLeaveInRecovery(): Boolean = mutex.withLock { wholeInRecovery() }

    /** The last save failed, and every edit is in a recovery copy that was written completely. */
    private fun wholeInRecovery(): Boolean {
        val copy = recovery
        return !(loading || !saveFailed || overLimit || copy.revision != revision || copy.partial || copy.file?.isFile != true || pendingPlacements.isNotEmpty())
    }

    /** The user stays in a note that was about to close: the save that [close] called off is due again. */
    fun saveLater() { if (dirty) debounce.schedule() }

    /** Undoes [leaveInRecovery]: the sign-in it made way for did not happen, so the note is open and unsaved again. */
    fun takeBack() {
        abandoned = false
        closed = false
        graph.busy.set(busyOwner, protected)
    }
}

/** The text box size last chosen on this device: a new box starts at it (desktop `readLastNoteTextFieldFontSize`). */
object TextBoxMemory {
    @Volatile var fontSize: Int = ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_FONT
}
