package ch.fasrv.fanotes.companion

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ch.fasrv.fanotes.famd.FamdTooLargeException
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.vault.NothingToRestoreException
import ch.fasrv.fanotes.vault.RecoveryCopy
import ch.fasrv.fanotes.vault.VaultNode
import ch.fasrv.fanotes.vault.restoreRecoveredWork
import ch.fasrv.fanotes.vault.titleOf
import java.io.File
import kotlinx.coroutines.*

/** Work that could not be saved where it belongs: a note's recovery copy, or the kept text of a text file. */
class LostWork(
    val file: File,
    /** The file of the library the work belongs to; null when that is not known. */
    val source: String?,
    /** When it was kept, as milliseconds. */
    val keptAt: Long,
    val size: Long,
    val modifiedAt: Long,
    /** False: the copy is cut off or damaged. */
    val complete: Boolean,
    /** Set for a note's copy; null for the text of a text file. */
    val note: RecoveryCopy?,
) {
    /** The name to show; null when it is not known. */
    val name: String? get() = source?.let { if (note != null) titleOf(it) else it.substringAfterLast('/') }?.takeIf { it.isNotBlank() }
}

/**
 * The recovery copies on this phone and what the user does with them (see RecoveryScreen). It lives with the model, so
 * a rotation or leaving the page stops nothing. Opening a copy makes something new and leaves the copy where it is;
 * only the user deletes one. Main thread only; files are read and written off it.
 */
class RecoveryList(
    private val graph: CompanionGraph,
    private val scope: CoroutineScope,
    /** The copy the open note is still writing to: it is not offered, and not deleted under the editor. */
    private val openCopy: () -> File?,
    private val say: (String) -> Unit,
    /** A new note or file is at the path. */
    private val made: (String) -> Unit,
) {
    var items by mutableStateOf<List<LostWork>>(emptyList()); private set
    var loaded by mutableStateOf(false); private set
    /** The copy being opened; nothing else is opened or deleted meanwhile. */
    var opening by mutableStateOf<File?>(null); private set
    /** The copy the delete question is about. */
    var asking by mutableStateOf<LostWork?>(null); private set
    /** Title and body of what the user has to read about a copy just opened, or not. */
    var problem by mutableStateOf<Pair<String, String>?>(null); private set
    /** A copy the user has not seen in the list yet: the library says so in one line. */
    var unseen by mutableStateOf(false); private set

    private val prefs by lazy { graph.appContext.getSharedPreferences("recovery-list", Context.MODE_PRIVATE) }
    private var reading: Job? = null
    /** Runs on IO before a copy is read (tests hold it there). */
    internal var beforeOpen: () -> Unit = {}

    fun refresh() {
        reading?.cancel()
        reading = scope.launch {
            val found = withContext(Dispatchers.IO) { runCatching { read() to prefs.getLong(SEEN, 0L) } }.getOrNull() ?: return@launch
            items = found.first.filter { it.file != openCopy() }
            unseen = items.any { it.modifiedAt > found.second }
            loaded = true
        }
    }

    /** The list is on screen: the library's line goes until another copy appears. */
    fun seen() {
        val newest = items.maxOfOrNull { it.modifiedAt } ?: return
        unseen = false
        prefs.edit().putLong(SEEN, newest).apply()
    }

    private fun read(): List<LostWork> {
        val notes = graph.noteRecovery.list().map { copy ->
            val kept = copy.savedAt?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() } ?: copy.modifiedAt
            LostWork(copy.file, copy.path, kept, copy.size, copy.modifiedAt, copy.complete, copy)
        }
        val texts = graph.textRecovery.list()
        val paths = HashMap<String, String>()
        if (texts.isNotEmpty()) {
            fun walk(nodes: List<VaultNode>) {
                for (node in nodes) { paths[graph.textRecovery.fileFor(node.path).name] = node.path; walk(node.children) }
            }
            runCatching { walk(graph.store.tree(includeFiles = true)) }
        }
        return (notes + texts.map { LostWork(it, paths[it.name], it.lastModified(), it.length(), it.lastModified(), true, null) })
            .sortedByDescending { it.modifiedAt }
    }

    /** Puts the work of [item] into a new note (or file). No existing one is changed, and the copy stays. */
    fun open(item: LostWork) {
        if (opening != null) return
        opening = item.file
        scope.launch {
            try {
                // Not cut short: the new note is whole or not there.
                val result = withContext(Dispatchers.IO + NonCancellable) {
                    beforeOpen()
                    item.note?.let(::restoreNote) ?: restoreText(item)
                }
                graph.engine.notifyLocalChange()
                made(result.path)
                val name = if (item.note != null) titleOf(result.path) else result.path.substringAfterLast('/')
                when {
                    result.damaged -> problem = t(R.string.recovery_partial_title) to t(R.string.recovery_damaged, name)
                    result.missing -> problem = t(R.string.recovery_partial_title) to t(R.string.recovery_missing_attachment, name)
                    else -> say(t(R.string.recovery_restored, name))
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: NothingToRestoreException) { refuse(R.string.recovery_nothing) }
            catch (_: FamdTooLargeException) { refuse(R.string.recovery_too_large) }
            catch (_: JsonLimitException) { refuse(R.string.recovery_too_large) }
            catch (_: OutOfMemoryError) { refuse(R.string.recovery_no_memory) }
            catch (_: Exception) { refuse(R.string.recovery_failed); refresh() }
            finally { opening = null }
        }
    }

    private fun refuse(body: Int) { problem = t(R.string.recovery_problem_title) to t(body) }

    private class Made(val path: String, val damaged: Boolean, val missing: Boolean)

    private fun restoreNote(copy: RecoveryCopy): Made {
        val work = graph.noteRecovery.read(copy)
        // The new note is written in several steps: no conversion of it in between.
        val restored = graph.noteGate.holdingAll {
            restoreRecoveredWork(graph.store, graph.vault, work, t(R.string.recovery_suffix), t(R.string.untitled_note))
        }
        return Made(restored.path, damaged = !work.complete, missing = work.complete && !restored.complete)
    }

    /** A new text file beside the old one, under a name no other file has. */
    private fun restoreText(item: LostWork): Made {
        val source = item.source
        val leaf = source?.substringAfterLast('/')
        val folder = source?.substringBeforeLast('/', "")?.takeIf { it.isNotEmpty() && graph.vault.exists(it) }.orEmpty()
        val dot = leaf?.lastIndexOf('.')?.takeIf { it > 0 }
        val name = if (leaf == null) "${t(R.string.recovery_text_name)}.txt" else {
            val stem = if (dot == null) leaf else leaf.substring(0, dot)
            "$stem ${t(R.string.recovery_suffix)}${dot?.let { leaf.substring(it) }.orEmpty()}"
        }
        val path = graph.noteGate.holdingAll { item.file.inputStream().use { graph.store.importFile(folder, name, it, Long.MAX_VALUE) } }
        return Made(path, damaged = false, missing = false)
    }

    fun ask(item: LostWork) { if (opening == null) asking = item }
    fun dismissQuestion() { asking = null }
    fun dismissProblem() { problem = null }

    /** The user said yes: deletes exactly the copy that was asked about. */
    fun delete() {
        val item = asking ?: return
        asking = null
        if (item.file == openCopy()) { say(t(R.string.recovery_in_use)); refresh(); return }
        scope.launch {
            val gone = withContext(Dispatchers.IO) {
                item.note?.let(graph.noteRecovery::delete) ?: graph.textRecovery.delete(item.file, item.size, item.modifiedAt)
            }
            say(t(if (gone) R.string.recovery_deleted else R.string.recovery_changed))
            refresh()
        }
    }

    private companion object { const val SEEN = "seen" }
}
