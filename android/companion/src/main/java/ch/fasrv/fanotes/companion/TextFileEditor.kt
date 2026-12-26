package ch.fasrv.fanotes.companion

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.WrapText
import androidx.compose.material.icons.outlined.BrokenImage
import androidx.compose.material.icons.outlined.Done
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewModelScope
import ch.fasrv.fanotes.vault.TextFileContent
import ch.fasrv.fanotes.vault.TextFileState
import ch.fasrv.fanotes.vault.readTextFile
import ch.fasrv.fanotes.vault.writeTextFile
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Edits one plain-text file of the library. The file is marked busy while it is open so sync does not replace it,
 * every save goes through the vault's atomic write and tells the sync engine, and the file keeps its line endings.
 */
class TextFileController(private val graph: CompanionGraph, private val scope: CoroutineScope, val path: String) {
    var loading by mutableStateOf(true); private set
    var state by mutableStateOf<TextFileState?>(null); private set
    var text by mutableStateOf(""); private set
    var dirty by mutableStateOf(false); private set
    var saving by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    var missing by mutableStateOf(false); private set
    /** True when the file may not be written: too large, not text, or write-protected on this device. */
    var readOnly by mutableStateOf(true); private set
    private var meta: TextFileContent? = null
    private var revision = 0L
    private var savedRevision = 0L
    private val debounce = DebouncedSave(scope, now = android.os.SystemClock::elapsedRealtime) { save() }
    private val mutex = Mutex()
    /** This editor's own entry in the busy paths: other owners never clear it. */
    private val busyOwner = "text:" + java.util.UUID.randomUUID()

    init { graph.openTextFiles.add(this); load() }

    private fun load() {
        graph.busy.add(busyOwner, setOf(path))
        scope.launch {
            try {
                val read = withContext(Dispatchers.IO) { readTextFile(graph.vault, path)?.let { it to graph.vault.isReadOnly(path) } }
                if (read == null) missing = true
                else {
                    val (result, protectedFile) = read
                    state = result.first
                    meta = result.second
                    text = result.second?.text.orEmpty()
                    readOnly = result.first != TextFileState.Editable || protectedFile
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: OutOfMemoryError) { error = t(R.string.too_large_for_memory) }
            catch (failure: Exception) { error = failure.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_open_note) }
            finally { loading = false }
            // A file that is not edited needs no protection from sync.
            if (readOnly) graph.busy.clear(busyOwner)
        }
    }

    fun editText(value: String) {
        if (readOnly || value == text) return
        text = value
        revision++; dirty = true; error = null
        debounce.schedule()
    }

    fun flush() { debounce.cancel(); scope.launch { save() } }

    /** Never cancelled half way (see [DebouncedSave]). */
    suspend fun save(): Boolean = withContext(NonCancellable) { saveLocked() }

    private suspend fun saveLocked(): Boolean = mutex.withLock {
        val original = meta ?: return@withLock true
        if (readOnly || savedRevision == revision) return@withLock true
        val target = revision
        val next = original.copy(text = text)
        saving = true
        try {
            meta = debounce.write { withContext(Dispatchers.IO) { writeTextFile(graph.vault, path, next).also { graph.engine.notifyLocalChange() } } }
            savedRevision = target
            dirty = revision != target
            error = null
            true
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (failure: Exception) { error = failure.message?.takeIf { it.isNotBlank() }?.let(::shownText) ?: t(R.string.could_not_save_draft); false }
        finally { saving = false }
    }

    /** What was saved before [leaveInRecovery] counted the kept text as saved. */
    private var leftAt = 0L

    /** Stores the unsaved text in the app's own storage and tells the user; false when even that failed. */
    private suspend fun keepUnsaved(): Boolean {
        val kept = withContext(NonCancellable + Dispatchers.IO) { runCatching { graph.textRecovery.write(path, text) }.isSuccess }
        if (kept) graph.notices.tryEmit(t(R.string.text_file_unsaved_kept, path.substringAfterLast('/')))
        return kept
    }

    /**
     * For a sign-in, after [save] failed: true once the text is kept in the app's own storage and this page writes no
     * more. False when that failed too, or something was typed meanwhile.
     */
    suspend fun leaveInRecovery(): Boolean = withContext(NonCancellable) {
        mutex.withLock {
            val target = revision
            if (!keepUnsaved() || revision != target) return@withLock false
            leftAt = savedRevision
            savedRevision = target
            dirty = false
            readOnly = true
            graph.busy.clear(busyOwner)
            graph.openTextFiles.remove(this@TextFileController)
            true
        }
    }

    /** Undoes [leaveInRecovery]: the sign-in it made way for did not happen, so the page writes again. */
    fun takeBack() {
        savedRevision = leftAt
        dirty = true
        readOnly = false
        graph.busy.add(busyOwner, setOf(path))
        graph.openTextFiles.add(this)
    }

    /** Saves what is left and lets sync touch the file again. */
    fun close() {
        debounce.cancel()
        scope.launch {
            var saved = true
            do { if (!save().also { saved = it }) break } while (dirty)
            // The page is gone and so is its banner: keep the text that could not be written and say so. When even that
            // failed there is nothing left to protect, so the file is released to sync either way.
            if (!saved && dirty && !keepUnsaved()) graph.notices.tryEmit(t(R.string.text_file_unsaved_lost, path.substringAfterLast('/')))
            graph.busy.clear(busyOwner)
            graph.openTextFiles.remove(this@TextFileController)
        }
    }
}

/** The text-file page body: a monospace editor with a status line, a wrap switch and a save button. */
@Composable
fun TextFileEditorView(model: CompanionModel, path: String, name: String) {
    // One that could not be saved is shown again as it is, with what was typed.
    val controller = remember(path) { model.takeUnsaved(path) ?: TextFileController(model.graph, model.viewModelScope, path) }
    val owner = LocalLifecycleOwner.current
    val context = LocalContext.current
    DisposableEffect(owner, controller) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_PAUSE) controller.flush() }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer); controller.close() }
    }
    var wrap by rememberSaveable(path) { mutableStateOf(true) }
    val scheme = MaterialTheme.colorScheme
    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            if (!controller.readOnly) StatusLine(when { controller.error != null -> t(R.string.save_needs_attention); controller.saving -> t(R.string.saving); controller.dirty -> t(R.string.unsaved_changes); else -> t(R.string.saved_on_this_device) },
                when { controller.error != null -> StateTone.Error; controller.dirty || controller.saving -> StateTone.Warning; else -> StateTone.Accent }, Modifier.weight(1f).padding(start = 12.dp))
            else Spacer(Modifier.weight(1f))
            ActionIcon(Icons.AutoMirrored.Outlined.WrapText, if (wrap) t(R.string.text_file_no_wrap) else t(R.string.text_file_wrap)) { wrap = !wrap }
            if (!controller.readOnly) ActionIcon(Icons.Outlined.Done, t(R.string.save_note)) { controller.flush() }
        }
        when {
            controller.loading -> LoadingState(t(R.string.loading))
            controller.missing -> EmptyState(Icons.Outlined.BrokenImage, t(R.string.file_unavailable), t(R.string.file_unavailable_body))
            controller.state == TextFileState.TooLarge || controller.state == TextFileState.NotText || controller.state == TextFileState.Mixed -> Column(Modifier.padding(Space.md)) {
                InfoBanner(name, when (controller.state) { TextFileState.TooLarge -> t(R.string.text_file_too_large); TextFileState.Mixed -> t(R.string.text_file_mixed); else -> t(R.string.text_file_not_text) }, t(R.string.open_in_another_app), tone = StateTone.Warning,
                    onAction = { openFileInAnotherApp(context, model.graph.root, model.graph.root.resolve(path)) })
            }
            else -> {
                if (controller.error != null) Box(Modifier.padding(horizontal = Space.md)) { InfoBanner(t(R.string.note_needs_attention), shownText(controller.error), tone = StateTone.Error) }
                if (controller.readOnly) Box(Modifier.padding(horizontal = Space.md)) { InfoBanner(name, t(R.string.text_file_read_only), tone = StateTone.Warning) }
                val horizontal = rememberScrollState()
                Box(Modifier.weight(1f).fillMaxWidth().background(scheme.surface).padding(Space.page).then(if (wrap) Modifier else Modifier.horizontalScroll(horizontal))) {
                    BasicTextField(controller.text, controller::editText,
                        // The text field always wraps at its width; without wrapping it gets a wide page to scroll sideways.
                        (if (wrap) Modifier.fillMaxSize() else Modifier.fillMaxHeight().width(3000.dp)),
                        readOnly = controller.readOnly,
                        textStyle = MaterialTheme.typography.bodyMedium.copy(color = scheme.onSurface, fontFamily = CompanionMono),
                        cursorBrush = SolidColor(scheme.primary))
                }
            }
        }
    }
}
