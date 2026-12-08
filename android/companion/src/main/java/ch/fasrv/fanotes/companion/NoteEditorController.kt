package ch.fasrv.fanotes.companion

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.NoteTextFieldEditor
import ch.fasrv.fanotes.desk.NoteTextFieldSurface
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.desk.writeNoteTextFieldsAndTombstones
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.ink.PdfInkEditSetup
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.famd.FamdTooLargeException
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.vault.NoteChangedOnDiskException
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.OpenNote
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Owns drafts and serialized writes across recomposition, rotation, and editor mode changes: the note's text, its ink
 * (on a Markdown sheet or on the pages of a PDF) and its text boxes. Every save goes through
 * [ch.fasrv.fanotes.vault.NoteStore.save] with the disk guard; the PDF file itself is never written.
 */
class NoteEditorController(private val graph: CompanionGraph, private val scope: CoroutineScope, val path: String,
    /** Runs before a note is parsed: frees the list caches so the parse has the most heap. */
    private val beforeParse: () -> Unit = {},
) : TextBoxHost {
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
    var saving by mutableStateOf(false); private set
    var dirty by mutableStateOf(false); private set
    var canUndo by mutableStateOf(false); private set
    var canRedo by mutableStateOf(false); private set
    /** A note whose handwriting is too large or still missing must stay unchanged: nothing is written from this screen. */
    /** Also a `.fanote` while this device may not write archives (the flag is off): it shows, but is not edited. */
    val readOnly: Boolean get() = note?.let { it.inkTooLarge || it.inkPending || (ch.fasrv.fanotes.vault.isFanotePath(it.path) && !graph.fanoteWritable()) } == true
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
    private val debounce = DebouncedSave(scope) { save() }
    private val mutex = Mutex()
    private var protected = setOf(path, companionPath(path, ".famd"), companionPath(path, ".md"))
    /** This editor's own entry in the busy paths: other owners (the planner hold, another editor) never clear it. */
    private val busyOwner = "editor:" + java.util.UUID.randomUUID()
    /** When the edit was last stored as a recovery copy after the vault refused it (see [keepRecovery]). */
    private var recoveryRevision = -1L
    private var recoveryAtMs = 0L

    init { load() }
    fun load() {
        graph.busy.add(busyOwner, protected)
        loading = true; error = null
        scope.launch {
            try {
                val loaded = withContext(Dispatchers.IO) {
                    check(graph.vault.exists(path)) { t(R.string.note_gone) }
                    beforeParse()
                    val bytes = graph.store.inkFileBytes(path)
                    val limit = graph.store.readLimit()
                    graph.store.readNote(path, limit).also {
                        graph.schulnetzLog.info("notes open id=${shortHash(path)} bytes=$bytes limit=$limit tooLarge=${it.inkTooLarge} ${heapSummary()}")
                    }
                }
                note = loaded
                // Remove only the ink marker, preserving worksheet markers and surrounding prose.
                markdown = loaded.markdown.replace(Regex("<!--\\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\\s*-->"), "").trimEnd()
                loadGeneration++
                session = InkSession(loaded.document).also { it.fixedSheet = loaded.kind == NoteKind.PDF }
                document = loaded.document
                pdfSetup = null
                markerToRecord = null
                boxes = NoteTextFieldEditor(loaded.payload)
                textFields = boxes!!.fields
                selectedTextField = null
                rememberSheet(loaded.document)
                protected = protected + ".fanotes/assets/${loaded.inkId}.json"
                // Nothing is edited while the handwriting is missing or too large, so sync may replace the files meanwhile.
                if (loaded.inkPending || loaded.inkTooLarge) graph.busy.clear(busyOwner) else graph.busy.set(busyOwner, protected)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: OutOfMemoryError) {
                // A huge file must not take the app down: say so and leave the note unchanged.
                graph.schulnetzLog.info("notes open out of memory id=${shortHash(path)} ${heapSummary()}")
                graph.busy.clear(busyOwner)
                error = t(R.string.too_large_for_memory)
            }
            catch (failure: Exception) { error = failure.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_open_note) }
            finally { loading = false }
        }
    }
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
        canUndo = session?.canUndo == true; canRedo = session?.canRedo == true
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
            if (editor.afterGrow(sheetWidth, sheetHeight, doc.sourceWidth, doc.sourceHeight, (doc.originX - sheetOriginX).coerceAtLeast(0.0), (doc.originY - sheetOriginY).coerceAtLeast(0.0))) {
                textFields = editor.fields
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
        val editor = boxes ?: return
        textFields = editor.fields
        changed()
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
    fun undo() { if (session?.undo() == true) inkChanged(drawn = false) }
    fun redo() { if (session?.redo() == true) inkChanged(drawn = false) }
    private fun changed() {
        if (readOnly) return
        revision++; dirty = true; error = null
        debounce.schedule()
    }
    /** Saves now; a `.fanote`'s working copy is then packed into its archive (the app may be left or killed next). */
    fun flush() {
        debounce.cancel()
        scope.launch {
            save()
            if (ch.fasrv.fanotes.vault.isFanotePath(path)) graph.scope.launch { graph.packFanotes() }
        }
    }
    /** Never cancelled half way: the write on IO would finish anyway, and its new disk stamp must be kept (see [DebouncedSave]). */
    suspend fun save(): Boolean = withContext(NonCancellable) { saveLocked() }

    private suspend fun saveLocked(): Boolean = mutex.withLock {
        val opened = note ?: return@withLock !loading
        if (savedRevision == revision) return@withLock true
        // Never write a sidecar for a note whose handwriting has not arrived (see OpenNote.inkPending).
        if (opened.inkPending || opened.inkTooLarge) return@withLock true
        val target = revision
        val ink = document ?: return@withLock false
        val text = markdown
        val editor = boxes
        val sentBoxes = editor?.fields.orEmpty()
        val base = editor?.base
        val marker = markerToRecord
        // The boxes, tombstones and frame marker as this device has them; the note as read stays the disk-check baseline.
        val patch: (JsonValue.Obj) -> Unit = { payload ->
            if (editor != null) {
                val written = writeNoteTextFieldsAndTombstones(payload, sentBoxes, editor.tombstones)
                payload.put("textFields", written.fields["textFields"])
                payload.put("textFieldTombstones", written.fields["textFieldTombstones"])
            }
            if (marker != null && payload.double("pdfFrame") == null) payload.put("pdfFrame", jsonNumber(marker.toDouble()))
        }
        // Only a real edit that removes the prose, the strokes and the boxes may replace a note with a blank file.
        if (!noteBlank(opened.markdown, opened.document, parseNoteTextFields(opened.payload.array("textFields"))) && noteBlank(text, ink, sentBoxes)) rememberCleared(opened)
        saving = true
        try {
            // guardDisk: a version written meanwhile by another device is never overwritten (see NoteStore.save).
            val saved = withContext(Dispatchers.IO) {
                graph.store.save(opened, ink, text, textFieldBase = base, guardDisk = true, payloadPatch = patch).also { graph.engine.notifyLocalChange() }
            }
            note = saved
            if (editor != null) {
                editor.saved(sentBoxes, saved.payload)
                textFields = editor.fields
                if (selectedTextField != null && editor.field(selectedTextField!!) == null) selectedTextField = null
            }
            if (marker != null) markerToRecord = null
            savedRevision = target
            dirty = revision != target
            error = null
            if (recoveryRevision >= 0) {
                withContext(Dispatchers.IO) { graph.noteRecovery.clear(opened.path) }
                recoveryRevision = -1L
            }
            true
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (changed: NoteChangedOnDiskException) {
            // The edit is in the conflict copy; the note shows the version on disk again.
            graph.schulnetzLog.info("notes save conflict id=${shortHash(opened.path)}")
            graph.engine.notifyLocalChange()
            graph.vaultChanges.tryEmit(Unit)
            graph.notices.tryEmit(t(R.string.note_changed_elsewhere, changed.conflictPath.substringAfterLast('/')))
            // Strokes made while this save ran are not in that copy: the pending save stores them as one more copy first.
            if (revision == target) {
                savedRevision = revision
                dirty = false
                load()
            }
            false
        }
        catch (_: FamdTooLargeException) { tooLargeToSave(opened, ink, text, target); false }
        catch (_: JsonLimitException) { tooLargeToSave(opened, ink, text, target); false }
        catch (_: OutOfMemoryError) { error = t(R.string.too_large_for_memory); false }
        catch (failure: Exception) { error = failure.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_save_draft); false }
        finally { saving = false }
    }

    /**
     * The note grew past what a note file can hold. Nothing was written, the edit stays open here, and a copy of it
     * goes to the app's own storage (not the vault), so closing or losing the app does not lose it either.
     */
    private suspend fun tooLargeToSave(opened: OpenNote, ink: InkDocument, text: String, target: Long) {
        error = t(R.string.note_too_large_to_save)
        keepRecovery(opened, ink, text, target)
    }

    /** At most every 30 seconds while editing, so a large page is not rewritten on every stroke. */
    private suspend fun keepRecovery(opened: OpenNote, ink: InkDocument, text: String, target: Long) {
        val now = System.currentTimeMillis()
        if (target == recoveryRevision || (recoveryRevision >= 0 && now - recoveryAtMs < 30_000)) return
        try {
            withContext(Dispatchers.IO) { graph.noteRecovery.write(opened.path, text, ink, ch.fasrv.fanotes.famd.isoNow(now)) }
            recoveryRevision = target
            recoveryAtMs = now
            graph.schulnetzLog.info("notes save refused too large id=${shortHash(opened.path)} recovery=kept")
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Throwable) {
            graph.schulnetzLog.info("notes save refused too large id=${shortHash(opened.path)} recovery=failed")
        }
    }
    private fun rememberCleared(opened: OpenNote) {
        ch.fasrv.fanotes.sync.clearedSyncPaths(opened.path).forEach(graph.engine::markCleared)
    }

    private fun noteBlank(text: String, document: InkDocument, fields: List<NoteTextField>): Boolean =
        ch.fasrv.fanotes.sync.noteIsBlank(text, document, fields)

    suspend fun close(): Boolean {
        debounce.cancel()
        if (loading) return false
        selectTextField(null)
        // A refused edit is kept in app storage even when it changed less than 30 seconds ago.
        recoveryAtMs = 0L
        // Repeat if input changed while the IO save was in flight.
        do { if (!save()) return false } while (dirty && !readOnly)
        graph.busy.clear(busyOwner)
        return true
    }
}

/** The text box size last chosen on this device: a new box starts at it (desktop `readLastNoteTextFieldFontSize`). */
object TextBoxMemory {
    @Volatile var fontSize: Int = ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_FONT
}
