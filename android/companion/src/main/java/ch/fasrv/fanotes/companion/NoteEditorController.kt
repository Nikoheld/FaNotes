package ch.fasrv.fanotes.companion

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ch.fasrv.fanotes.famd.companionPath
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

/** Owns drafts and serialized writes across recomposition, rotation, and editor mode changes. */
class NoteEditorController(private val graph: CompanionGraph, private val scope: CoroutineScope, val path: String,
    /** Runs before a note is parsed: frees the list caches so the parse has the most heap. */
    private val beforeParse: () -> Unit = {},
) {
    var note by mutableStateOf<OpenNote?>(null); private set
    var markdown by mutableStateOf(""); private set
    var document by mutableStateOf<InkDocument?>(null); private set
    var session: InkSession? = null; private set
    var loading by mutableStateOf(true); private set
    var error by mutableStateOf<String?>(null); private set
    var saving by mutableStateOf(false); private set
    var dirty by mutableStateOf(false); private set
    var canUndo by mutableStateOf(false); private set
    var canRedo by mutableStateOf(false); private set
    /**
     * Nothing is ever written from this screen: a PDF opens for reading only (its page and the desktop's annotations
     * cannot be shown together on a phone), and a note whose handwriting is too large or still missing must stay unchanged.
     */
    val readOnly: Boolean get() = note?.let { it.kind == NoteKind.PDF || it.inkTooLarge || it.inkPending } == true
    private var revision = 0L
    private var savedRevision = 0L
    private var debounce: Job? = null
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
                session = InkSession(loaded.document)
                document = loaded.document
                protected = protected + ".fanotes/assets/${loaded.inkId}.json"
                // Nothing is edited while the handwriting is missing or too large, or for a PDF, so sync may replace the files meanwhile.
                if (loaded.inkPending || loaded.inkTooLarge || loaded.kind == NoteKind.PDF) graph.busy.clear(busyOwner) else graph.busy.set(busyOwner, protected)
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
    fun editText(value: String) { markdown = value; changed() }
    fun inkChanged() {
        document = session?.document
        canUndo = session?.canUndo == true; canRedo = session?.canRedo == true
        changed()
    }
    fun undo() { if (session?.undo() == true) inkChanged() }
    fun redo() { if (session?.redo() == true) inkChanged() }
    private fun changed() {
        if (readOnly) return
        revision++; dirty = true; error = null
        debounce?.cancel()
        debounce = scope.launch { delay(750); save() }
    }
    fun flush() { debounce?.cancel(); scope.launch { save() } }
    suspend fun save(): Boolean = mutex.withLock {
        val opened = note ?: return@withLock !loading
        if (savedRevision == revision) return@withLock true
        // Never write a sidecar for a note whose handwriting has not arrived (see OpenNote.inkPending).
        if (opened.inkPending || opened.inkTooLarge || opened.kind == NoteKind.PDF) return@withLock true
        val target = revision
        val ink = document ?: return@withLock false
        val text = markdown
        // Only a real edit that removes the prose and the strokes may replace a note with a blank file.
        if (!noteBlank(opened.markdown, opened.document) && noteBlank(text, ink)) rememberCleared(opened)
        saving = true
        try {
            // guardDisk: a version written meanwhile by another device is never overwritten (see NoteStore.save).
            val saved = withContext(Dispatchers.IO) { graph.store.save(opened, ink, text, guardDisk = true).also { graph.engine.notifyLocalChange() } }
            note = saved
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
        val path = opened.path
        val lower = path.lowercase()
        when {
            lower.endsWith(".pdf") -> graph.engine.markCleared(companionPath(path, ".famd"))
            lower.endsWith(".famd") -> {
                graph.engine.markCleared(path)
                graph.engine.markCleared(companionPath(path, ".md"))
            }
            else -> {
                graph.engine.markCleared(path)
                graph.engine.markCleared(companionPath(path, ".famd"))
            }
        }
    }

    private fun noteBlank(text: String, document: InkDocument): Boolean {
        val prose = text.replace(Regex("<!--\\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\\s*-->"), "").trim()
        if (prose.isNotEmpty()) return false
        if (document.strokes.any { it.points.isNotEmpty() || it.figurePaths.isNotEmpty() }) return false
        val fields = document.extras.array("textFields")?.items.orEmpty()
        return fields.none { field ->
            val value = (field as? JsonValue.Obj)?.string("text")
            !value.isNullOrBlank()
        }
    }

    suspend fun close(): Boolean {
        debounce?.cancel()
        if (loading) return false
        // A refused edit is kept in app storage even when it changed less than 30 seconds ago.
        recoveryAtMs = 0L
        // Repeat if input changed while the IO save was in flight.
        do { if (!save()) return false } while (dirty && !readOnly)
        graph.busy.clear(busyOwner)
        return true
    }
}
