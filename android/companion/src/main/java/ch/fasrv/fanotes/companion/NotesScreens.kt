@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
package ch.fasrv.fanotes.companion

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.border
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.automirrored.outlined.Article
import androidx.compose.material.icons.automirrored.outlined.InsertDriveFile
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.automirrored.outlined.Redo
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import ch.fasrv.fanotes.sync.FileSyncProblem
import ch.fasrv.fanotes.sync.FileSyncStatus
import ch.fasrv.fanotes.sync.FileSyncWait
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.vault.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.ZoneId

/** The text preview of a note, loaded off the main thread; null for other kinds and while it loads. */
@Composable
fun rememberNotePreview(model: CompanionModel, node: VaultNode): NotePreview? =
    produceState<NotePreview?>(null, node.path, node.modifiedAt) { value = if (node.kind.isNote) runCatching { model.loadPreview(node) }.getOrNull() else null }.value

/** The paper thumbnail of a library entry: the picture itself, the handwriting, or the icon of its kind. */
@Composable
fun NoteThumb(model: CompanionModel, node: VaultNode, preview: NotePreview?, modifier: Modifier = Modifier, width: androidx.compose.ui.unit.Dp = 52.dp, height: androidx.compose.ui.unit.Dp = 64.dp) {
    val density = LocalDensity.current
    val picture by produceState<android.graphics.Bitmap?>(null, node.path, node.modifiedAt, node.kind) {
        value = if (node.kind == NoteKind.IMAGE) decodeFileThumbnail(model.graph.root.resolve(node.path), with(density) { 104.dp.roundToPx() }, with(density) { 128.dp.roundToPx() }) else null
    }
    Box(modifier.size(width, height).clip(MaterialTheme.shapes.small).background(LocalCompanionSemantics.current.paper)
        .border(1.dp, LocalCompanionSemantics.current.hairline, MaterialTheme.shapes.small), contentAlignment = Alignment.Center) {
        val ink = preview?.ink
        val image = picture
        if (image != null) Image(image.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = androidx.compose.ui.layout.ContentScale.Crop)
        else if (ink != null && ink.strokes.isNotEmpty()) InkThumbnail(ink, Modifier.fillMaxSize().padding(5.dp), cacheKey = "${node.path}:${node.modifiedAt}")
        else Icon(kindIcon(node.kind), null, Modifier.size(24.dp), tint = LocalCompanionSemantics.current.paperInk.copy(alpha = 0.55f))
    }
}

/** What a note shows under its title: its text, a hint for big handwriting, or the kind of a file. */
@Composable
fun noteExcerpt(node: VaultNode, preview: NotePreview?): String =
    if (node.kind.isNote) preview?.text.orEmpty().ifBlank { if (preview?.largeInk == true) t(R.string.large_handwriting) else "" } else kindLabel(node.kind)

/** The folder of a library entry, empty at the top level. */
fun folderOf(node: VaultNode): String = node.path.substringBeforeLast('/', "")

@Composable
fun NoteRow(model: CompanionModel, node: VaultNode, onMore: (() -> Unit)? = null, showFolder: Boolean = true, onClick: () -> Unit) {
    val preview = rememberNotePreview(model, node)
    val inset = if (LocalInGroup.current) 16.dp else 0.dp
    val shownName = if (node.kind.isNote) displayNoteTitle(node.name, t(R.string.untitled_note)) else node.name
    val ago = editAgoText(node.modifiedAt, System.currentTimeMillis())
    val meta = if (showFolder) listOf(folderOf(node).substringAfterLast('/').ifBlank { null }, ago).filterNotNull().joinToString("  ·  ") else ago
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).padding(start = inset, end = if (onMore != null) 4.dp else inset, top = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        NoteThumb(model, node, preview)
        Column(Modifier.weight(1f)) {
            Text(shownName, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            val excerpt = noteExcerpt(node, preview)
            if (excerpt.isNotBlank()) Text(excerpt.replace('\n', ' '), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
            // A file the user added: what happens to it, until the server has it (see UploadWatch). Only this row reads
            // its own status, so a progress step recomposes one row, not the list.
            val watch = model.graph.uploadWatch
            val upload by remember(node.path) { watch.states.map { it[node.path] }.distinctUntilChanged() }.collectAsState(watch.states.value[node.path])
            if (node.kind == NoteKind.FOLDER || upload == null) Text(meta, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
            else UploadStateLine(upload!!, onRetry = { watch.retry() })
        }
        if (onMore != null) ActionIcon(Icons.Outlined.MoreVert, t(R.string.actions_for, shownName), onClick = onMore)
    }
}

/** The status of a file on its way to the server, in the row's meta line; what can change by asking again offers a retry. */
@Composable
private fun UploadStateLine(status: FileSyncStatus, onRetry: () -> Unit) {
    val text = when (status) {
        is FileSyncStatus.Uploading -> t(R.string.upload_state_uploading_percent, (status.fraction * 100).toInt())
        is FileSyncStatus.Done -> t(R.string.upload_state_done)
        is FileSyncStatus.Waiting -> when (status.reason) {
            FileSyncWait.QUEUED -> t(R.string.upload_state_uploading)
            FileSyncWait.OFFLINE -> t(R.string.upload_state_waiting)
            FileSyncWait.SIGNED_OUT -> t(R.string.upload_state_signed_out)
            FileSyncWait.PAUSED -> t(R.string.upload_state_paused)
            FileSyncWait.BUSY, FileSyncWait.FORMAT -> t(R.string.upload_state_waiting_other)
        }
        is FileSyncStatus.Failed -> when (status.problem) {
            FileSyncProblem.TOO_LARGE -> t(R.string.upload_state_too_large)
            FileSyncProblem.QUOTA -> t(R.string.upload_state_account_full)
            FileSyncProblem.SERVER_FULL -> t(R.string.upload_state_server_full)
            FileSyncProblem.DUPLICATE_NAME -> t(R.string.upload_state_duplicate)
            FileSyncProblem.UNREADABLE -> t(R.string.upload_state_unreadable)
            FileSyncProblem.NOT_SYNCED -> t(R.string.upload_state_local_only)
            FileSyncProblem.MISSING, FileSyncProblem.REFUSED -> t(R.string.upload_state_failed)
        }
    }
    val failed = (status is FileSyncStatus.Failed && status.problem != FileSyncProblem.SERVER_FULL) || (status is FileSyncStatus.Waiting && (status.reason == FileSyncWait.PAUSED || status.reason == FileSyncWait.SIGNED_OUT))
    val retry = (status is FileSyncStatus.Waiting && (status.reason == FileSyncWait.OFFLINE || status.reason == FileSyncWait.PAUSED)) ||
        (status is FileSyncStatus.Failed && status.problem == FileSyncProblem.REFUSED)
    val color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = color, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp, end = 8.dp).weight(1f, fill = false))
        if (retry) TextButton(onClick = onRetry) { Text(t(R.string.try_again)) }
    }
}

private val PLAIN_FILE_KINDS = setOf(NoteKind.IMAGE, NoteKind.AUDIO, NoteKind.VIDEO, NoteKind.FILE)

/** The icon of a library entry: its own for every kind of file. */
fun kindIcon(kind: NoteKind) = when (kind) {
    NoteKind.PDF -> Icons.Outlined.PictureAsPdf
    NoteKind.IMAGE -> Icons.Outlined.Image
    NoteKind.AUDIO -> Icons.Outlined.AudioFile
    NoteKind.VIDEO -> Icons.Outlined.VideoFile
    NoteKind.STORY -> Icons.AutoMirrored.Outlined.MenuBook
    NoteKind.FOLDER -> Icons.Outlined.Folder
    NoteKind.FILE -> Icons.AutoMirrored.Outlined.InsertDriveFile
    NoteKind.MARKDOWN -> Icons.AutoMirrored.Outlined.Article
}

@Composable
fun kindLabel(kind: NoteKind): String = when (kind) {
    NoteKind.IMAGE -> t(R.string.kind_image)
    NoteKind.AUDIO -> t(R.string.kind_audio)
    NoteKind.VIDEO -> t(R.string.kind_video)
    NoteKind.STORY -> t(R.string.kind_story)
    NoteKind.FILE -> t(R.string.kind_file)
    else -> ""
}

@Composable
fun InkThumbnail(document: InkDocument, modifier: Modifier = Modifier, cacheKey: String = document.updatedAt) {
    val density = LocalDensity.current
    val bitmap by produceState(null as android.graphics.Bitmap?, cacheKey, document.updatedAt, document.strokes.size) {
        val width = with(density) { 116.dp.roundToPx() }
        val height = with(density) { 136.dp.roundToPx() }
        val cached = CompanionImageCache.ink(cacheKey, width, height)
        value = cached ?: rasterizeInkThumbnail(document, width, height).also {
            CompanionImageCache.putInk(cacheKey, width, height, it)
        }
    }
    val image = bitmap
    if (image != null) Image(image.asImageBitmap(), t(R.string.handwriting_preview), modifier)
}

@Composable
fun InkPreview(document: InkDocument, modifier: Modifier = Modifier) {
    val session = remember { InkSession(document) }
    AndroidView(
        factory = { context -> CompanionInkView(context, session) {}.also { it.readOnly = true } },
        update = { view -> view.readOnly = true; view.bindDocument(document) },
        modifier = modifier.clipToBounds(),
    )
}

@Composable
fun NotesScreen(model: CompanionModel) {
    var query by rememberSaveable { mutableStateOf("") }
    // Back clears an active search before it leaves the screen.
    BackHandler(enabled = query.isNotEmpty()) { query = "" }
    var mode by rememberSaveable { mutableStateOf(LIBRARY_BROWSE) }
    var results by remember { mutableStateOf<List<NoteResult>>(emptyList()) }
    var docs by remember { mutableStateOf<List<DocHit>>(emptyList()) }
    val context = androidx.compose.ui.platform.LocalContext.current
    // The folder the next pick goes to: the open folder, or the one chosen in a folder's action sheet.
    var uploadTo by rememberSaveable { mutableStateOf<String?>(null) }
    val uploader = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        model.uploadFiles(context, uris, uploadTo ?: model.noteFolder)
        uploadTo = null
    }
    val startUpload = { folder: String? -> uploadTo = folder; uploader.launch(arrayOf("*/*")) }
    var searching by remember { mutableStateOf(false) }
    var searchError by remember { mutableStateOf<String?>(null) }
    var folderDialog by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<VaultNode?>(null) }
    LaunchedEffect(model.tree) { model.recovery.refresh() }
    LaunchedEffect(query, model.tree) {
        if (query.isBlank()) { searching = false; results = emptyList(); return@LaunchedEffect }
        searching = true; searchError = null
        delay(250)
        try {
            docs = model.searchDocuments(query.trim())
            results = if (model.docStatus.ready) emptyList() else model.findNotes(query.trim()).filter { r -> docs.none { it.path == r.node.path } }
        } catch (error: Exception) { if (error is kotlinx.coroutines.CancellationException) throw error; searchError = t(R.string.could_not_search_notes) }
        searching = false
    }
    Column {
        Row(Modifier.fillMaxWidth().padding(start = Space.page, end = 8.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            SearchField(query, { query = it }, t(R.string.search_all_notes), Modifier.weight(1f))
            ActionIcon(Icons.Outlined.FileUpload, t(R.string.upload_files)) { startUpload(null) }
            Box {
                ActionIcon(Icons.Outlined.MoreVert, t(R.string.library_options)) { menu = true }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text(t(R.string.upload_files)) }, leadingIcon = { Icon(Icons.Outlined.UploadFile, null) }, onClick = { menu = false; startUpload(null) })
                    DropdownMenuItem(text = { Text(t(R.string.new_folder)) }, leadingIcon = { Icon(Icons.Outlined.CreateNewFolder, null) }, onClick = { menu = false; folderDialog = true })
                    DropdownMenuItem(text = { Text(t(R.string.recently_deleted)) }, leadingIcon = { Icon(Icons.Outlined.DeleteOutline, null) }, onClick = { menu = false; model.navigate(Page.Trash) })
                    if (model.recovery.items.isNotEmpty()) DropdownMenuItem(text = { Text(t(R.string.recovery_copies)) }, leadingIcon = { Icon(Icons.Outlined.SettingsBackupRestore, null) }, onClick = { menu = false; model.navigate(Page.Recovery) })
                }
            }
        }
        if (query.isBlank()) LibraryTabs(listOf(LIBRARY_BROWSE to t(R.string.library), LIBRARY_RECENT to t(R.string.recently_edited), LIBRARY_PDFS to t(R.string.library_tab_pdfs)), mode, { mode = it }, Modifier.padding(horizontal = Space.page))
        if (model.loading) { Box(Modifier.padding(horizontal = Space.page)) { SkeletonRows(4, t(R.string.opening_your_library)) }; return }
        val nodes = remember(mode, model.notes, model.tree) { if (mode == LIBRARY_BROWSE) model.notes else libraryFlat(mode, model.tree) }
        val openNode = { node: VaultNode ->
            if (node.kind == NoteKind.FILE && fileEditFor(node.kind, node.name) != FileEdit.Text && fileEditFor(node.kind, node.name) != FileEdit.Office) openFileInAnotherApp(context, model.graph.root, model.graph.root.resolve(node.path)) else model.openNote(node.path)
        }
        // The card and the lesson strip belong to the top of the library only.
        val leadNote = remember(model.tree) { continueNote(model.tree) }
        val lessonNote = if (LessonNotes.matcher == null) null else remember(model.tree, model.snapshot) {
            val zone = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE
            val today = java.time.LocalDate.now(zone)
            val lesson = nextCommitment(model.cachedAgenda(listOf(today), zone).values.flatten(), java.time.Instant.now(), zone)?.takeIf { it.kind == AgendaKind.Lesson }
            lesson?.let { LessonNotes.noteFor(it, flattenNotes(model.tree)) }
        }
        ScreenList {
            if (query.isNotBlank()) {
                val docKeys = docs.uniqueKeys { "doc:${it.path}:${it.page}:${it.label}" }
                if (searching) item(key = "searching") { LinearProgressIndicator(Modifier.fillMaxWidth().padding(vertical = 12.dp), trackColor = LocalCompanionSemantics.current.sunken) }
                if (searchError != null) item(key = "search-error") { InfoBanner(t(R.string.search_unavailable), shownText(searchError), error = true) }
                if (!searching && results.isEmpty() && docs.isEmpty() && searchError == null) item(key = "search-empty") { EmptyState(Icons.Outlined.SearchOff, t(R.string.no_matching_notes), t(R.string.search_by_title_note_text_or_an_existing_handwri)) }
                item(key = "doc-status") { DocIndexStatusLine(model.docStatus, Modifier.padding(vertical = 4.dp)) }
                itemsIndexed(docs, key = { index, _ -> docKeys[index] }) { index, hit ->
                    GroupItem(index, docs.size) { DocHitRow(hit) { model.openNote(hit.path, DocTarget(hit.page, hit.label, query.trim())) } }
                }
                if (docs.isNotEmpty() && results.isNotEmpty()) item(key = "doc-gap") { Spacer(Modifier.height(12.dp)) }
                itemsIndexed(results, key = { _, it -> "result:${it.node.path}" }) { index, result -> GroupItem(index, results.size) { NoteRow(model, result.node, { selected = result.node }) { model.openNote(result.node.path) } } }
            } else if (mode != LIBRARY_BROWSE) {
                if (nodes.isEmpty()) item(key = "empty") {
                    if (mode == LIBRARY_PDFS) EmptyState(Icons.Outlined.PictureAsPdf, t(R.string.library_no_pdfs_title), t(R.string.library_no_pdfs_body))
                    else EmptyState(Icons.Outlined.AutoStories, t(R.string.a_home_for_your_notes), t(R.string.create_a_note_to_start_writing_everything_saves))
                }
                item(key = "top-gap") { Spacer(Modifier.height(8.dp)) }
                itemsIndexed(nodes, key = { _, it -> "node:${it.path}" }) { index, node ->
                    GroupItem(index, nodes.size) { NoteRow(model, node, { selected = node }) { openNode(node) } }
                }
            } else {
                if (model.noteFolder.isNotBlank()) item(key = "crumbs") {
                    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        TextButton(onClick = { model.openFolder("") }) { Icon(Icons.Outlined.Home, null, Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text(t(R.string.my_notes)) }
                        val crumbs = model.noteFolder.split('/')
                        crumbs.forEachIndexed { index, crumb ->
                            Icon(Icons.Outlined.ChevronRight, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            TextButton(onClick = { model.openFolder(crumbs.take(index + 1).joinToString("/")) }) { Text(crumb, fontWeight = if (index == crumbs.lastIndex) FontWeight.SemiBold else FontWeight.Normal) }
                        }
                    }
                }
                if (model.noteFolder.isBlank() && model.recovery.unseen) item(key = "recovery") { RecoveryLine(model) }
                if (nodes.isEmpty()) item(key = "empty") { EmptyState(Icons.Outlined.AutoStories, if (model.noteFolder.isBlank()) t(R.string.a_home_for_your_notes) else t(R.string.this_folder_is_ready), t(R.string.create_a_note_to_start_writing_everything_saves)) }
                if (model.noteFolder.isBlank() && leadNote != null) {
                    item(key = "continue") { Box(Modifier.padding(top = 12.dp)) { ContinueCard(model, leadNote) { model.openNote(leadNote.path) } } }
                    if (lessonNote != null) item(key = "lesson-note") { Box(Modifier.padding(top = 8.dp)) { LessonNoteStrip(displayNoteTitle(lessonNote.name, t(R.string.untitled_note))) { model.openNote(lessonNote.path) } } }
                }
                val folders = nodes.filter { it.kind == NoteKind.FOLDER }
                val files = nodes.filter { it.kind != NoteKind.FOLDER }
                if (folders.isNotEmpty()) {
                    item(key = "folders-head") { SectionLabel(t(R.string.library_folders), t(R.string.new_folder), count = folders.size, topPadding = 16.dp) { folderDialog = true } }
                    item(key = "folders") { FolderTiles(model, folders, { model.openFolder(it.path) }, { selected = it }) }
                }
                if (files.isNotEmpty()) {
                    item(key = "notes-head") { SectionLabel(t(R.string.my_notes), count = files.size, topPadding = 16.dp) }
                    itemsIndexed(files, key = { _, it -> "node:${it.path}" }) { index, node ->
                        GroupItem(index, files.size) { NoteRow(model, node, { selected = node }, showFolder = false) { openNode(node) } }
                    }
                } else if (folders.isNotEmpty()) item(key = "new-folder-gap") { Spacer(Modifier.height(8.dp)) }
            }
        }
    }
    if (folderDialog) NameDialog(t(R.string.new_folder), t(R.string.folder_name), t(R.string.create), onDismiss = { folderDialog = false }) { model.createFolder(it); folderDialog = false }
    selected?.let { NoteActions(model, it, onUpload = { folder -> startUpload(folder) }) { selected = null } }
}

@Composable
private fun NoteActions(model: CompanionModel, node: VaultNode, onUpload: (String) -> Unit, onDismiss: () -> Unit) {
    var action by remember { mutableStateOf("") }
    if (action == "rename") {
        // A media file keeps its extension; only the name before it is edited.
        val initial = if (node.kind in PLAIN_FILE_KINDS) node.name.substringBeforeLast('.') else node.name
        NameDialog(t(R.string.rename), t(R.string.name), t(R.string.save), initial, onDismiss) { model.renameNote(node, it); onDismiss() }; return
    }
    if (action == "trash") {
        ConfirmDialog(t(R.string.move_to_recently_deleted, when { node.kind == NoteKind.FOLDER -> t(R.string.folder_noun); node.kind.isNote -> t(R.string.note_noun); else -> t(R.string.file_noun) }), t(R.string.you_can_restore_it_from_this_device_s_library_me), t(R.string.move), onDismiss) { model.trashNote(node); onDismiss() }; return
    }
    KantiSheet(onDismiss = onDismiss) {
        SheetTitle(if (action == "move") t(R.string.move_to_folder) else node.name, onDismiss)
        if (action == "move") {
            val folders = flattenFolders(model.tree).filterNot { it.path == node.path || it.path.startsWith("${node.path}/") }
            Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState())) {
                Group(color = LocalCompanionSemantics.current.sunken.copy(alpha = 0.55f)) {
                    SettingRow(Icons.Outlined.FolderOpen, t(R.string.my_notes), chevron = false) { model.moveNote(node, ""); onDismiss() }
                    folders.forEach { folder -> FineDivider(); SettingRow(Icons.Outlined.Folder, folder.name, folder.path, chevron = false) { model.moveNote(node, folder.path); onDismiss() } }
                }
            }
        } else {
            val context = androidx.compose.ui.platform.LocalContext.current
            Group(color = LocalCompanionSemantics.current.sunken.copy(alpha = 0.55f)) {
                if (node.kind == NoteKind.FOLDER) {
                    SettingRow(Icons.Outlined.FileUpload, t(R.string.upload_here), chevron = false) { onUpload(node.path); onDismiss() }
                    FineDivider()
                }
                if (fileEditFor(node.kind, node.name) != null) {
                    SettingRow(Icons.Outlined.Edit, t(R.string.edit_file), chevron = false) { model.editFile(context, node.path, node.kind); onDismiss() }
                    FineDivider()
                }
                if (node.kind in PLAIN_FILE_KINDS) {
                    SettingRow(Icons.AutoMirrored.Outlined.OpenInNew, t(R.string.open_in_another_app), chevron = false) {
                        openFileInAnotherApp(context, model.graph.root, model.graph.root.resolve(node.path))
                        onDismiss()
                    }
                    FineDivider()
                }
                SettingRow(Icons.Outlined.DriveFileRenameOutline, t(R.string.rename), chevron = false) { action = "rename" }
                FineDivider()
                SettingRow(Icons.AutoMirrored.Outlined.DriveFileMove, t(R.string.move_to_folder), chevron = false) { action = "move" }
                if (node.kind == NoteKind.MARKDOWN) { FineDivider(); SettingRow(Icons.Outlined.ContentCopy, t(R.string.duplicate), chevron = false) { model.duplicateNote(node); onDismiss() } }
                FineDivider()
                SettingRow(Icons.Outlined.DeleteOutline, t(R.string.move_to_recently_deleted_2), tone = StateTone.Error, chevron = false) { action = "trash" }
            }
        }
    }
}

@Composable
fun TrashScreen(model: CompanionModel) {
    var trash by remember { mutableStateOf<List<TrashItem>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(model.tree) {
        try { trash = withContext(Dispatchers.IO) { model.graph.store.listTrash() } } catch (failure: Exception) { error = t(R.string.could_not_read_trash) }
    }
    if (trash == null && error == null) { Box(Modifier.padding(horizontal = Space.page)) { SkeletonRows(3) }; return }
    val items = trash.orEmpty()
    ScreenList {
        item(key = "help") { StatusLine(t(R.string.deleted_notes_stay_on_this_device_restoring_adds), StateTone.Neutral, Modifier.padding(vertical = 12.dp)) }
        if (error != null) item(key = "error") { InfoBanner(t(R.string.recently_deleted_unavailable), shownText(error), error = true) }
        if (trash?.isEmpty() == true) item(key = "empty") { EmptyState(Icons.Outlined.DeleteOutline, t(R.string.nothing_here), t(R.string.notes_you_remove_from_the_library_will_appear_he)) }
        itemsIndexed(items, key = { _, it -> it.id }) { index, item ->
            GroupItem(index, items.size) {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) { Text(item.name, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis); Text(item.path, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    TextButton(onClick = { model.restoreNote(item.id) { trash = trash.orEmpty().filterNot { it.id == item.id } } }) { Text(t(R.string.restore)) }
                }
            }
        }
    }
}

@Composable
fun NoteEditorScreen(model: CompanionModel) {
    val editor = model.editor ?: return
    var mode by rememberSaveable(editor.path) { mutableStateOf(model.pendingEditorMode ?: "read") }
    LaunchedEffect(editor.path) { model.pendingEditorMode = null }
    var tools by rememberInkTools(editor.path)
    val owner = LocalLifecycleOwner.current
    val focus = LocalFocusManager.current
    DisposableEffect(owner, editor) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_PAUSE) editor.flush() }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer); editor.flush() }
    }
    // Back closes an open text box before it leaves the note.
    BackHandler(enabled = editor.selectedTextField != null) { editor.selectTextField(null) }
    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            ActionIcon(Icons.AutoMirrored.Outlined.ArrowBack, t(R.string.save_and_go_back)) { model.closeEditor() }
            Column(Modifier.weight(1f).padding(start = 4.dp)) {
                Text(editor.note?.title ?: t(R.string.opening_note), style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (!editor.readOnly) StatusLine(when { editor.error != null -> t(R.string.save_needs_attention); editor.saving -> t(R.string.saving); editor.dirty -> t(R.string.unsaved_changes); else -> t(R.string.saved_on_this_device) },
                    when { editor.error != null -> StateTone.Error; editor.dirty || editor.saving -> StateTone.Warning; else -> StateTone.Accent })
            }
            // A PDF note: the pen switches between reading the pages and writing on them.
            if (editor.isPdf && !editor.readOnly && !editor.loading) {
                val writing = mode == "ink"
                ActionIcon(if (writing) Icons.AutoMirrored.Outlined.MenuBook else Icons.Outlined.Draw, if (writing) t(R.string.pdf_read) else t(R.string.pdf_draw)) {
                    editor.selectTextField(null)
                    mode = if (writing) "read" else "ink"
                }
            }
            if (!editor.readOnly) ActionIcon(Icons.Outlined.Done, t(R.string.save_note), enabled = editor.note != null) { editor.flush() }
        }
        if (editor.loading) { LoadingState(t(R.string.opening_note)); return }
        val bannerError = editor.bannerError
        if (bannerError != null) {
            Box(Modifier.padding(Space.md)) { InfoBanner(t(R.string.note_needs_attention), shownText(bannerError), if (editor.note == null) t(R.string.try_again) else t(R.string.save_again), true, onAction = { if (editor.note == null) editor.load() else editor.flush() }) }
        }
        if (editor.note == null) return
        if (editor.note?.inkTooLarge == true) {
            // The handwriting stays as it is. The text, if there is any, still reads below.
            Box(Modifier.padding(horizontal = Space.md, vertical = Space.sm)) { InfoBanner(t(R.string.note_ink_too_large_title), t(R.string.note_ink_too_large_body), tone = StateTone.Warning) }
        }
        val held = editor.note?.inkHeld?.takeIf { it != ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING }
        if (held != null) {
            // The pages read below. The way out is the one of the computer app.
            Box(Modifier.padding(horizontal = Space.md, vertical = Space.sm)) {
                InfoBanner(shownText(held.sentence), "", t(R.string.pdf_own_name), tone = StateTone.Warning, onAction = { model.givePdfItsOwnName(editor) })
            }
        }
        if (editor.note?.inkPending == true) {
            // The handwriting is still on its way: say so instead of opening an empty note that could be saved over it.
            Box(Modifier.padding(Space.md)) {
                InfoBanner(t(R.string.note_ink_pending_title), t(R.string.note_ink_pending_body), if (model.busy) null else t(R.string.sync_now), tone = StateTone.Warning,
                    onAction = { model.syncThenReopen(editor) })
            }
            // A note that never arrives must not keep the PDF read-only for good.
            val sync by model.graph.engine.state.collectAsStateWithLifecycle()
            if (editor.note?.inkHeld != null && !model.busy && sync.status != ch.fasrv.fanotes.sync.SyncStatus.SYNCING) {
                TextButton(onClick = { model.givePdfItsOwnName(editor) }, modifier = Modifier.padding(horizontal = Space.md)) { Text(t(R.string.pdf_own_name)) }
            }
            if (!editor.isPdf) return
        }
        // A note with oversized handwriting opens for reading only: nothing here may be written back.
        val shownMode = if (editor.readOnly) "read" else mode
        if (editor.isPdf) {
            val writing = shownMode == "ink"
            // Boxes the desktop put on its blank side pages are kept as they are and shown only there.
            val sideBoxes = ch.fasrv.fanotes.desk.noteTextFieldsOnSidePages(editor.textFields)
            if (sideBoxes > 0) StatusLine(tp(R.plurals.text_boxes_on_side_pages, sideBoxes, sideBoxes), StateTone.Neutral, Modifier.padding(horizontal = Space.page, vertical = 2.dp))
            Box(Modifier.weight(1f).fillMaxWidth()) { NoteReading(model, editor, model.editorTarget, pdfTools = if (writing) tools else null) {} }
            if (writing) InkToolbar(editor, tools, { tools = it }, pdf = true)
            return
        }
        if (!editor.readOnly) {
            SegmentedTabs(listOf("read" to t(R.string.editor_read), "text" to t(R.string.editor_text), "ink" to t(R.string.editor_ink)), mode, { focus.clearFocus(); editor.selectTextField(null); mode = it },
                Modifier.padding(horizontal = Space.page, vertical = 6.dp))
            HorizontalDivider(color = LocalCompanionSemantics.current.hairline)
        }
        when (shownMode) {
            "text" -> MarkdownTextTab(editor, Modifier.weight(1f))
            "ink" -> {
                MarkdownInkPane(editor, tools, Modifier.weight(1f))
                InkToolbar(editor, tools, { tools = it }, pdf = false)
            }
            else -> Box(Modifier.weight(1f).fillMaxWidth()) { NoteReading(model, editor, model.editorTarget) { mode = "ink" } }
        }
    }
}
