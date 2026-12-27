package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.InsertNote
import ch.fasrv.fanotes.desk.InsertedNote
import ch.fasrv.fanotes.desk.NoteInsertHistory
import ch.fasrv.fanotes.desk.NoteInsertProblem
import ch.fasrv.fanotes.desk.insertNote
import ch.fasrv.fanotes.desk.sheetOf
import ch.fasrv.fanotes.desk.withInsertedNoteAgain
import ch.fasrv.fanotes.desk.withoutInsertedNote
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.vault.InsertSource
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.deleteInserted
import ch.fasrv.fanotes.vault.insertRoom
import ch.fasrv.fanotes.vault.insertWorksheetsOf
import ch.fasrv.fanotes.vault.insertedPicturesThere
import ch.fasrv.fanotes.vault.readInsertArchive
import ch.fasrv.fanotes.vault.readInsertSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext

/** What the insertion needs from the open note; the view model is the only one to implement it. */
interface NoteInsertHost {
    val scope: CoroutineScope
    val graph: AppGraph
    val insertTarget: InsertTarget?
    /** Takes back what a hand on the page is just rubbing out; does nothing when none is. */
    fun takeBackRubbing()
    /** Saves the note; false when it could not be saved. */
    suspend fun saveForInsert(): Boolean
    /** Puts the joined note on the screen in one go; false when the note changed since [stamp] (nothing happened then). */
    fun showInserted(stamp: InsertTarget, result: InsertedNote): Boolean
    /** Reads a picked document with the import limits; null when it cannot be read (the host has said why). */
    suspend fun readPicked(uri: android.net.Uri): ByteArray?
    fun say(text: String)
}

/** The open note at one moment. Two are the same while nothing was edited, undone or loaded in between. */
class InsertTarget(val path: String, val kind: NoteKind, val readOnly: Boolean, val revision: Any, val note: () -> InsertNote)

/** "Insert a note into this note": the dialog's state and the steps, one insertion at a time. */
class NoteInsertFlow(private val host: NoteInsertHost) {
    sealed interface State {
        data object Closed : State
        data object Choosing : State
        data object Working : State
        data class Failed(val message: String) : State
    }

    val state = MutableStateFlow<State>(State.Closed)
    val history = NoteInsertHistory()

    /** Height in page px the paper gives a text; set while a page is on screen, called on the main thread. */
    var textHeight: ((String) -> Double?)? = null
    private var job: Job? = null

    fun open() {
        if (host.insertTarget == null) return host.say("Öffne zuerst eine Notiz.")
        if (state.value == State.Closed) state.value = State.Choosing
    }

    /** Closes the dialog; a running insertion stops and leaves the note as it was. */
    fun close() {
        job?.cancel()
        job = null
        state.value = State.Closed
    }

    fun insertVaultNote(path: String) = run { target ->
        val graph = host.graph
        val paths = graph.vault.walkFiles().map { it.path }
        readInsertSource(graph.store, graph.vault, path, target.path, paths)
    }

    /** A document from the system's file picker; null when it was closed without one: the dialog then stays as it is. */
    fun insertPicked(uri: android.net.Uri?) {
        if (uri == null) return
        run { target ->
            val bytes = withContext(Dispatchers.Main) { host.readPicked(uri) } ?: throw CancellationException("not read")
            readInsertArchive(bytes, null, target.path, emptyList())
        }
    }

    private fun run(read: suspend (InsertTarget) -> InsertSource) {
        if (job?.isActive == true) return
        state.value = State.Working
        job = host.scope.launch {
            try {
                insert(read)
                state.value = State.Closed
            } catch (stopped: CancellationException) {
                if (state.value == State.Working) state.value = State.Choosing
                throw stopped
            } catch (problem: NoteInsertProblem) {
                state.value = State.Failed(problem.message.orEmpty())
            } catch (_: OutOfMemoryError) {
                state.value = State.Failed(NoteInsertProblem("source-too-big").message.orEmpty())
            } catch (error: Exception) {
                val fallback = NoteInsertProblem("failed").message.orEmpty()
                state.value = State.Failed(ch.fasrv.fanotes.desk.userVisibleFailure(error, fallback) ?: fallback)
            }
        }
    }

    private suspend fun insert(read: suspend (InsertTarget) -> InsertSource) {
        host.takeBackRubbing()
        val first = host.insertTarget ?: throw NoteInsertProblem("source-gone")
        if (first.kind == NoteKind.PDF) throw NoteInsertProblem("into-pdf")
        if (first.readOnly) throw NoteInsertProblem("read-only")
        // Inserting a note into itself reads it from the disk, so what was written a moment ago has to be there.
        if (!host.saveForInsert()) throw NoteInsertProblem("unsaved")
        val source = withContext(Dispatchers.IO) { read(first) }
        val io = host.graph.vault
        var written = emptyList<String>()
        var shown = false
        try {
            if (sectionsOf(source.note.document).any { it.collapsed }) throw NoteInsertProblem("folded-source")
            repeat(3) {
                host.takeBackRubbing()
                val target = host.insertTarget?.takeIf { it.path == first.path } ?: throw NoteInsertProblem("switched")
                val open = target.note()
                // A section is paired with its heading by number: a folded one would hide other text after the insertion.
                if (sectionsOf(open.document).any { it.collapsed }) throw NoteInsertProblem("folded")
                val result = withContext(Dispatchers.Default) {
                    val note = InsertNote(open.markdown, open.document, open.payload, withContext(Dispatchers.IO) { insertWorksheetsOf(io, open.markdown) })
                    insertNote(note, source.note, { text ->
                        ensureActive()
                        // The layout belongs to the main thread; it gets one text at a time and stays free in between.
                        runBlocking(Dispatchers.Main) { textHeight?.invoke(text) } ?: throw NoteInsertProblem("failed")
                    })
                }
                withContext(Dispatchers.IO) { written = source.writeFiles(io, result.worksheets, insertRoom(host.graph.baseVault, first.path)) { host.graph.pendingInserts.expect(first.path, it) } }
                if (host.showInserted(target, result)) {
                    shown = true
                    return
                }
                // Written on, or a sync arrived: plan again below the new content.
                withContext(Dispatchers.IO) {
                    deleteInserted(io, written)
                    host.graph.pendingInserts.settled(first.path)
                }
                written = emptyList()
            }
            throw NoteInsertProblem("note-changed")
        } finally {
            withContext(kotlinx.coroutines.NonCancellable + Dispatchers.IO) {
                if (!shown) {
                    deleteInserted(io, written)
                    host.graph.pendingInserts.settled(first.path)
                }
                source.close()
            }
        }
    }

    /**
     * The note's text and payload without the insertion the ink step [stamp] made, null when that step is none. Throws
     * [NoteInsertProblem] when the inserted part was edited since: then nothing may be undone.
     */
    fun beforeUndo(stamp: Long, text: String, payload: JsonValue.Obj, current: ch.fasrv.fanotes.ink.InkDocument): Pair<String, JsonValue.Obj>? =
        history.undoable(stamp)?.let { withoutInsertedNote(text, payload, it, sheetOf(current)) }

    /** The same for a redo, asked after the ink step [stamp] came back and turned the page [current] into [target]. */
    fun afterRedo(stamp: Long, text: String, payload: JsonValue.Obj, current: ch.fasrv.fanotes.ink.InkDocument, target: ch.fasrv.fanotes.ink.InkDocument): Pair<String, JsonValue.Obj>? =
        history.redoable(stamp)?.let { placed ->
            val boxes = placed.boxes.joinToString("\n") { (it as? JsonValue.Obj)?.string("text").orEmpty() }
            if (!insertedPicturesThere(host.graph.vault, placed.inserted + "\n" + boxes)) throw NoteInsertProblem("step-gone")
            withInsertedNoteAgain(text, payload, placed, sheetOf(current), sheetOf(target))
        }
}

/** A copy of the open note's parts that later edits do not reach (the payload is changed in place by some editors). */
fun insertNoteOf(markdown: String, document: ch.fasrv.fanotes.ink.InkDocument, payload: JsonValue.Obj) =
    InsertNote(markdown, document, payload.deepCopy() as JsonValue.Obj, emptyList())
