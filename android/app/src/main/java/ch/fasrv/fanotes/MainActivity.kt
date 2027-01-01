package ch.fasrv.fanotes

import androidx.compose.material3.Text
import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.hoverable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.ui.zIndex
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.DriveFileMove
import androidx.compose.material.icons.automirrored.filled.InsertDriveFile
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.automirrored.filled.NoteAdd
import androidx.compose.material.icons.automirrored.filled.Redo
import androidx.compose.material.icons.automirrored.filled.Undo
import androidx.compose.material.icons.filled.CleaningServices
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.CreateNewFolder
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.FileCopy
import androidx.compose.material.icons.filled.FileUpload
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.ViewColumn
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SortByAlpha
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.pointer.isCtrlPressed as isPointerCtrlPressed
import androidx.compose.ui.input.pointer.isMetaPressed as isPointerMetaPressed
import androidx.compose.ui.input.pointer.isShiftPressed as isPointerShiftPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.key.utf16CodePoint
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import ch.fasrv.fanotes.desk.solveMathExpression
import ch.fasrv.fanotes.sync.localFolderAction
import ch.fasrv.fanotes.sync.pathIsSyncExcluded
import ch.fasrv.fanotes.sync.syncPrefixesFromSetting
import ch.fasrv.fanotes.desk.collectVaultTags
import ch.fasrv.fanotes.desk.filterVaultByTag
import ch.fasrv.fanotes.desk.TreeBox
import ch.fasrv.fanotes.desk.TreeRowBox
import ch.fasrv.fanotes.desk.breadcrumbsFor
import ch.fasrv.fanotes.desk.resolveTreeDrop
import ch.fasrv.fanotes.desk.canGoBack
import ch.fasrv.fanotes.desk.canGoForward
import ch.fasrv.fanotes.ink.InkTool
import ch.fasrv.fanotes.sync.SyncStatus
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.VaultNode
import kotlin.math.abs
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

class MainActivity : WatchedActivity() {
    private val model: FaNotesViewModel by viewModels()

    /** Closes the panel over the page; false when none is open. */
    internal var closePagePanel: () -> Boolean = { false }

    internal val pageKeys = PageKeys(this)

    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
        return pageKeys.beforeKey(event) || super.dispatchKeyEvent(event)
    }

    override fun dispatchTouchEvent(event: android.view.MotionEvent): Boolean {
        pageKeys.touched(event)
        return super.dispatchTouchEvent(event)
    }

    /** Escape that nothing on the screen took: while only the pen is in use, no field has the keys. */
    override fun onKeyDown(keyCode: Int, event: android.view.KeyEvent): Boolean =
        (keyCode == android.view.KeyEvent.KEYCODE_ESCAPE && event.hasNoModifiers() && closePagePanel()) || super.onKeyDown(keyCode, event)

    private val openTree = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri == null) return@registerForActivityResult
        // A provider that offers no persistable grant throws; the folder still works until the app restarts.
        val granted = runCatching {
            contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        }.isSuccess
        model.useTree(uri, granted)
    }
    private var bookImportFolder: String? = null
    private var pdfNoteFolder: String? = null
    private val importPdf = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val bookFolder = bookImportFolder
        val noteFolder = pdfNoteFolder
        bookImportFolder = null
        pdfNoteFolder = null
        if (bookFolder != null) importBook(uri, bookFolder) else importPdfNote(uri, noteFolder)
    }
    private val importImage = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        import(uri, pdf = false)
    }
    private var sheetIntoCurrent = true
    private val importSheet = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@registerForActivityResult
        val name = documentDisplayName(uri) ?: "Arbeitsblatt"
        val mime = contentResolver.getType(uri).orEmpty()
        val intoCurrent = sheetIntoCurrent
        model.readUriInBackground(uri) { bytes -> model.importWorksheetFile(name, bytes, mime, intoCurrent) }
    }
    private val importGlyph = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@registerForActivityResult
        model.readUriInBackground(uri) { bytes -> model.importGlyphBytes(bytes) }
    }
    private val importOneNote = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@registerForActivityResult
        val name = documentDisplayName(uri)
        model.readUriInBackground(uri) { bytes -> model.importOneNoteBytes(bytes, name) }
    }

    private fun documentDisplayName(uri: Uri): String? {
        val queried = runCatching {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
        }.getOrNull()
        return queried?.substringAfterLast('/')?.ifBlank { null }
            ?: uri.lastPathSegment?.substringAfterLast('/')?.ifBlank { null }
    }
    private val importAddon = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@registerForActivityResult
        model.readUriInBackground(uri) { bytes -> model.installAddonManifest(bytes.toString(Charsets.UTF_8)) }
    }
    private val importIcs = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@registerForActivityResult
        model.readUriInBackground(uri) { bytes -> model.importCalendarIcs(bytes.toString(Charsets.UTF_8)) }
    }
    private val exportIcs = registerForActivityResult(ActivityResultContracts.CreateDocument("text/calendar")) { uri ->
        if (uri == null) return@registerForActivityResult
        model.exportCalendarIcsTo(uri)
    }
    private val exportNotePdf = registerForActivityResult(ActivityResultContracts.CreateDocument("application/pdf")) { uri ->
        if (uri != null) model.exportOpenNotePdf(uri)
    }
    private var pendingDownload: String? = null
    private val downloadNote = registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val path = pendingDownload
        pendingDownload = null
        if (uri != null && path != null) model.saveNoteCopy(path, uri)
        else if (uri != null) {
            // The picker made the file, but which note it was for is gone: do not leave an empty file behind.
            runCatching { android.provider.DocumentsContract.deleteDocument(contentResolver, uri) }
            model.message.value = "Download abgebrochen. Bitte versuche es noch einmal."
        }
    }

    /** A reminder notification opens the calendar or the homework list. */
    private fun handleOpenIntent(intent: Intent?) {
        val destination = intent?.getStringExtra(ReminderScheduler.EXTRA_DESTINATION) ?: return
        intent.removeExtra(ReminderScheduler.EXTRA_DESTINATION)
        if (destination == "calendar" || destination == "tasks") model.showDestination(destination)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleOpenIntent(intent)
        handleSharedImport(intent)
    }

    /**
     * Files [ShareIntakeActivity] copied in from another app. Only copies inside the app's own `incoming` cache folder
     * are read: this activity is exported, and an outside app must not make it import the app's private files.
     */
    private fun handleSharedImport(intent: Intent?) {
        if (intent?.action != ShareIntakeActivity.ACTION_IMPORT) return
        val paths = intent.getStringArrayListExtra(ShareIntakeActivity.EXTRA_PATHS).orEmpty()
        val names = intent.getStringArrayListExtra(ShareIntakeActivity.EXTRA_NAMES).orEmpty()
        val mimes = intent.getStringArrayListExtra(ShareIntakeActivity.EXTRA_MIMES).orEmpty()
        val shortText = intent.getStringExtra(ShareIntakeActivity.EXTRA_TEXT)
        val textPath = intent.getStringExtra(ShareIntakeActivity.EXTRA_TEXT_PATH)
        val subject = intent.getStringExtra(ShareIntakeActivity.EXTRA_SUBJECT)
        intent.action = null
        intent.replaceExtras(Bundle())
        val inbox = java.io.File(cacheDir, ShareIntakeActivity.INCOMING_DIR).canonicalFile
        Thread({
            val text = shortText ?: textPath?.let { java.io.File(it).canonicalFile }?.takeIf { it.parentFile == inbox && it.isFile }?.let { runCatching { it.readText() }.getOrNull() }
            val files = paths.mapIndexed { index, path ->
                val file = path.takeIf { it.isNotEmpty() }?.let { java.io.File(it).canonicalFile }
                val own = file?.takeIf { it.parentFile == inbox }
                val bytes = if (own != null && own.isFile) runCatching { own.readBytes() }.getOrNull() else null
                // The copy stays until its note is written (the import deletes it); a failed import leaves it for a day.
                FaNotesViewModel.IncomingFile(names.getOrNull(index), mimes.getOrNull(index), bytes, own)
            } + if (textPath != null && text == null) listOf(FaNotesViewModel.IncomingFile(null, null, null)) else emptyList()
            // Copies left by an interrupted or failed share are not kept longer than a day.
            inbox.listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > 24L * 60 * 60 * 1000) it.delete() }
            runOnUiThread { model.importIncoming(files, text?.let { subject to it }) }
        }, "fanotes-share-import").start()
    }

    /**
     * What an open system picker is for survives the process being killed behind it (B-9): the download target, the
     * subject of a book import and where a worksheet goes.
     */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        bookImportFolder?.let { outState.putString(STATE_BOOK_FOLDER, it) }
        pdfNoteFolder?.let { outState.putString(STATE_PDF_FOLDER, it) }
        outState.putBoolean(STATE_SHEET_CURRENT, sheetIntoCurrent)
        pendingDownload?.let { outState.putString(STATE_DOWNLOAD, it) }
    }

    /**
     * Dark mode, font size, display size and language no longer recreate the window (B-8): open dialogs and typed text
     * stay. Compose follows the new configuration by itself; the UI language is read once per window, so a change
     * of it still builds the window again.
     */
    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        paintWindowChrome()
        val deviceLanguages = listOf(newConfig.locales[0].toLanguageTag())
        val language = ch.fasrv.fanotes.desk.resolveUiLanguage(model.deskSettings.value["ui-language"], deviceLanguages)
        if (language != ch.fasrv.fanotes.desk.ChromeText.language) recreate()
    }

    private fun restorePickerState(state: Bundle?) {
        if (state == null) return
        bookImportFolder = state.getString(STATE_BOOK_FOLDER)
        pdfNoteFolder = state.getString(STATE_PDF_FOLDER)
        sheetIntoCurrent = state.getBoolean(STATE_SHEET_CURRENT, true)
        pendingDownload = state.getString(STATE_DOWNLOAD)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        restorePickerState(savedInstanceState)
        if (ch.fasrv.fanotes.desk.ChromeText.catalog.isEmpty()) {
            val catalog = runCatching { (application as FaNotesApplication).englishCatalog.get() }.getOrNull().orEmpty()
            if (catalog.isNotEmpty()) {
                ch.fasrv.fanotes.desk.ChromeText.catalog = catalog
                ch.fasrv.fanotes.desk.ChromeText.catalogLanguage = "en"
            }
        }
        // targetSdk 36 enforces edge-to-edge; draw behind the bars and inset the Compose root instead.
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT),
        )
        paintWindowChrome()
        if (Build.VERSION.SDK_INT >= 30) {
            // A window without a display (a unit test's) throws here instead of answering null.
            val best = runCatching { display }.getOrNull()?.supportedModes?.maxByOrNull { it.refreshRate }
            if (best != null) window.attributes = window.attributes.apply { preferredDisplayModeId = best.modeId }
        }
        // The notification permission (Android 13+) is asked for where it is needed: Settings -> Bedienung -> Erinnerungen.
        if (savedInstanceState == null) handleOpenIntent(intent)
        if (savedInstanceState == null) handleSharedImport(intent)
        // A share that arrived while the writing mode was open and no editor window existed.
        ShareIntakeActivity.takeParked()?.let { handleSharedImport(it) }
        live = java.lang.ref.WeakReference(this)
        pageKeys.watch()
        setContent {
            LaunchedEffect(model) {
                model.glyphImports.collect {
                    importGlyph.launch(arrayOf("*/*"))
                }
            }
            LaunchedEffect(model) {
                model.oneNoteImports.collect {
                    importOneNote.launch(arrayOf("*/*", "application/zip", "text/html"))
                }
            }
            LaunchedEffect(model) {
                model.addonImports.collect {
                    importAddon.launch(arrayOf("application/json", "text/plain", "*/*"))
                }
            }
            val rawDesk by model.deskSettings.collectAsStateWithLifecycle()
            val css by model.customCss.collectAsStateWithLifecycle()
            var sheetDialog by remember { mutableStateOf(false) }
            val openForSheet by model.open.collectAsStateWithLifecycle()
            val desk = ch.fasrv.fanotes.desk.deskWithCustomCss(rawDesk, css)
            val catalogEpoch by model.uiCatalogEpoch.collectAsStateWithLifecycle()
            val deviceLanguages = listOf(java.util.Locale.getDefault().toLanguageTag())
            ch.fasrv.fanotes.desk.ChromeText.language = ch.fasrv.fanotes.desk.resolveUiLanguage(desk["ui-language"], deviceLanguages)
            val uiLanguage = ch.fasrv.fanotes.desk.ChromeText.language
            LaunchedEffect(catalogEpoch, uiLanguage) {
                // The catalog is the German -> language map of the active language; a switch loads the other one.
                if (uiLanguage != "de" && (ch.fasrv.fanotes.desk.ChromeText.catalog.isEmpty() || ch.fasrv.fanotes.desk.ChromeText.catalogLanguage != uiLanguage)) {
                    val catalog = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        ch.fasrv.fanotes.desk.loadCatalogResource(uiLanguage)
                    }
                    if (catalog.isNotEmpty()) {
                        ch.fasrv.fanotes.desk.ChromeText.catalog = catalog
                        ch.fasrv.fanotes.desk.ChromeText.catalogLanguage = uiLanguage
                        model.uiCatalogEpoch.value = model.uiCatalogEpoch.value + 1
                    }
                }
            }
            FaNotesTheme(
                desk["theme"].orEmpty(),
                desk["accent"].orEmpty(),
                desk["accent-secondary"].orEmpty(),
                desk["ui-font"].orEmpty(),
                ch.fasrv.fanotes.desk.parseCustomChrome(css),
            ) {
                val touchscreen = androidx.compose.ui.platform.LocalContext.current.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_TOUCHSCREEN)
                CompositionLocalProvider(LocalStudyPictures provides rememberStudyPictures(model), LocalTouch provides ch.fasrv.fanotes.desk.TouchMetrics(ch.fasrv.fanotes.desk.touchLarge(desk["touch-large"], touchscreen))) {
                WatchTyping((application as FaNotesApplication).graph.quiet::touched) {
                FaNotesScreen(
                    model = model,
                    onOpenVault = { openTree.launch(null) },
                    onImportPdf = {
                        bookImportFolder = null
                        pdfNoteFolder = null
                        importPdf.launch(arrayOf("application/pdf"))
                    },
                    onImportPdfIn = { folder ->
                        bookImportFolder = null
                        pdfNoteFolder = folder
                        importPdf.launch(arrayOf("application/pdf"))
                    },
                    onImportBook = { folder ->
                        pdfNoteFolder = null
                        bookImportFolder = folder
                        importPdf.launch(arrayOf("application/pdf"))
                    },
                    onImportImage = { importImage.launch(arrayOf("image/*")) },
                    onImportIcs = { importIcs.launch(arrayOf("text/calendar", "text/plain", "*/*")) },
                    onExportIcs = { exportIcs.launch("fanotes.ics") },
                    onExportPdf = { exportNotePdf.launch(ch.fasrv.fanotes.desk.PDF_EXPORT_FILE_NAME) },
                    onImportSheet = { sheetDialog = true },
                    worksheetImport = sheetDialog,
                    onDismissWorksheet = { sheetDialog = false },
                    onDownload = {
                        val path = model.open.value?.path.orEmpty()
                        if (!ch.fasrv.fanotes.desk.noteCanDownload(path)) model.refuseNoteDownload()
                        else {
                            pendingDownload = path
                            downloadNote.launch(ch.fasrv.fanotes.desk.noteDownloadFileName(path))
                        }
                    },
                )
                if (sheetDialog) {
                    WorksheetImportDialog(
                        noteTitle = openForSheet?.title,
                        onCurrent = {
                            sheetDialog = false
                            sheetIntoCurrent = true
                            importSheet.launch(arrayOf("application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"))
                        },
                        onNew = {
                            sheetDialog = false
                            sheetIntoCurrent = false
                            importSheet.launch(arrayOf("application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"))
                        },
                        onDismiss = { sheetDialog = false },
                    )
                }
                }
                }
            }
        }
    }

    override fun onDestroy() {
        if (live?.get() === this) live = null
        super.onDestroy()
    }

    override fun onResume() {
        super.onResume()
        model.appResumed()
        // The task timer counts the time the app was away (up to its limit) and stops when it was gone for longer.
        model.flushStudyTimer()
        model.resumeAccountStats()
    }

    override fun onPause() {
        model.flushStudyTimer()
        model.pauseAccountStats()
        model.saveInBackground()
        super.onPause()
    }

    /**
     * A pen stroke the system cancels as the app goes away is committed after [onPause] has saved, and the autosave waits
     * a moment: save again when the window is no longer visible, before the system may kill the process.
     */
    override fun onStop() {
        model.saveInBackground()
        // The write runs on an IO thread; once onStop returns the system may kill the process, so give it a moment.
        // Bounded (2 s) and not tied to the main thread, which the save's own continuation needs.
        model.awaitDiskWrites()
        super.onStop()
    }

    companion object {
        private const val STATE_BOOK_FOLDER = "picker.bookFolder"
        private const val STATE_PDF_FOLDER = "picker.pdfFolder"
        private const val STATE_SHEET_CURRENT = "picker.sheetIntoCurrent"
        private const val STATE_DOWNLOAD = "picker.download"
        private var live: java.lang.ref.WeakReference<MainActivity>? = null

        /**
         * Hands a share to the live editor window without bringing it to the top (main thread). [ShareIntakeActivity]
         * uses it while the writing mode is open, so the share does not clear the writing mode off the task.
         * False when there is no live window.
         */
        internal fun importInLiveWindow(handoff: Intent): Boolean {
            val activity = live?.get()?.takeIf { !it.isFinishing && !it.isDestroyed } ?: return false
            activity.handleSharedImport(handoff)
            return true
        }
    }

    private fun importPdfNote(uri: Uri?, folder: String?) {
        if (uri == null) return
        val name = documentDisplayName(uri) ?: "PDF-Notiz.pdf"
        model.readUriInBackground(uri) { bytes -> model.importPdfNote(folder, name, bytes) }
    }

    private fun importBook(uri: Uri?, folder: String) {
        if (uri == null) return
        val name = documentDisplayName(uri) ?: "Buch.pdf"
        model.readUriInBackground(uri) { bytes -> model.importSubjectBook(folder, name, bytes) }
    }

    private fun import(uri: Uri?, pdf: Boolean) {
        if (uri == null) return
        val name = documentDisplayName(uri) ?: if (pdf) "Document.pdf" else "Image.jpg"
        val mime = contentResolver.getType(uri).orEmpty()
        model.readUriInBackground(uri) { bytes -> model.importBytes(name, bytes, pdf, mime) }
    }

    private fun paintWindowChrome() {
        val night = resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK
        val systemDark = night == android.content.res.Configuration.UI_MODE_NIGHT_YES
        val chrome = ch.fasrv.fanotes.desk.windowChrome(model.deskSettings.value["theme"], systemDark)
        window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(android.graphics.Color.parseColor(chrome.window)))
        androidx.core.view.WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !chrome.dark
            isAppearanceLightNavigationBars = !chrome.dark
        }
    }
}

private fun VaultNode.toTreeKey(): ch.fasrv.fanotes.desk.TreeKeyNode =
    ch.fasrv.fanotes.desk.TreeKeyNode(path, kind == NoteKind.FOLDER, children.map { it.toTreeKey() })

private fun findVaultNode(nodes: List<VaultNode>, path: String): VaultNode? {
    for (node in nodes) {
        if (node.path == path) return node
        if (node.kind == NoteKind.FOLDER) findVaultNode(node.children, path)?.let { return it }
    }
    return null
}

@Composable
fun FaNotesTheme(
    themeName: String,
    accentHex: String = ch.fasrv.fanotes.desk.DEFAULT_ACCENT,
    accentSecondaryHex: String = ch.fasrv.fanotes.desk.DEFAULT_ACCENT_SECONDARY,
    uiFont: String = "inter",
    chrome: ch.fasrv.fanotes.desk.CustomChrome = ch.fasrv.fanotes.desk.CustomChrome(),
    content: @Composable () -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val family = androidx.compose.ui.text.font.FontFamily(loadUiTypeface(context, uiFont))
    val palette = ch.fasrv.fanotes.desk.themePalette(themeName, androidx.compose.foundation.isSystemInDarkTheme())
    val background = Color(android.graphics.Color.parseColor(palette.background))
    val surface = Color(android.graphics.Color.parseColor(palette.surface))
    val surfaceVariant = Color(android.graphics.Color.parseColor(palette.surfaceVariant))
    val onSurface = Color(android.graphics.Color.parseColor(palette.text))
    val danger = Color(android.graphics.Color.parseColor(chrome.danger ?: palette.danger))
    val statusInk = StatusInk(
        muted = Color(android.graphics.Color.parseColor(chrome.muted ?: palette.muted)),
        success = Color(android.graphics.Color.parseColor(chrome.success ?: palette.success)),
        warning = Color(android.graphics.Color.parseColor(chrome.warning ?: palette.warning)),
        soft = Color(android.graphics.Color.parseColor(chrome.soft ?: palette.soft)),
        panelActive = Color(android.graphics.Color.parseColor(palette.panelActive)),
        panelStrong = Color(android.graphics.Color.parseColor(palette.panelStrong)),
    )
    val accent = Color(android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.normalizeAccent(accentHex)))
    val onAccent = Color(android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.accentInk(accentHex)))
    val secondary = Color(android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.normalizeAccentSecondary(accentSecondaryHex)))
    val onSecondary = Color(android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.accentInk(accentSecondaryHex)))
    val baseScheme = if (palette.dark) {
        darkColorScheme(primary = accent, onPrimary = onAccent, secondary = secondary, onSecondary = onSecondary, onSurface = onSurface, background = background, surface = surface, surfaceVariant = surfaceVariant, error = danger)
    } else {
        lightColorScheme(primary = accent, onPrimary = onAccent, secondary = secondary, onSecondary = onSecondary, onSurface = onSurface, background = background, surface = surface, surfaceVariant = surfaceVariant, error = danger)
    }
    val scheme = baseScheme.copy(
        background = chrome.background?.let { Color(android.graphics.Color.parseColor(it)) } ?: baseScheme.background,
        surface = chrome.surface?.let { Color(android.graphics.Color.parseColor(it)) } ?: baseScheme.surface,
        onSurface = chrome.text?.let { Color(android.graphics.Color.parseColor(it)) } ?: baseScheme.onSurface,
        error = danger,
    ).let {
        // Menus, chips and switches: the theme's own colours instead of the lilac ones Material brings along.
        val chosen = accent.copy(alpha = 0.16f).compositeOver(it.surface)
        it.copy(
            surfaceTint = it.surface, surfaceBright = it.surface, surfaceDim = it.background,
            surfaceContainerLowest = it.surface, surfaceContainerLow = it.surface, surfaceContainer = it.surface,
            surfaceContainerHigh = statusInk.panelStrong.compositeOver(it.surface), surfaceContainerHighest = surfaceVariant,
            primaryContainer = chosen, onPrimaryContainer = it.onSurface, secondaryContainer = chosen, onSecondaryContainer = it.onSurface,
            tertiary = secondary, onTertiary = onSecondary, tertiaryContainer = chosen, onTertiaryContainer = it.onSurface,
            onSurfaceVariant = statusInk.soft, onBackground = it.onSurface,
            outline = it.onSurface.copy(alpha = 0.42f).compositeOver(it.surface), outlineVariant = it.onSurface.copy(alpha = 0.16f).compositeOver(it.surface),
        )
    }
    val view = androidx.compose.ui.platform.LocalView.current
    val bars = ch.fasrv.fanotes.desk.windowChrome(themeName, androidx.compose.foundation.isSystemInDarkTheme())
    androidx.compose.runtime.SideEffect {
        val window = view.context.findActivity()?.window ?: return@SideEffect
        window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(android.graphics.Color.parseColor(bars.window)))
        androidx.core.view.WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = !bars.dark
            isAppearanceLightNavigationBars = !bars.dark
        }
    }
    CompositionLocalProvider(LocalStatusInk provides statusInk, LocalDeskThemeId provides palette.id) {
        MaterialTheme(colorScheme = scheme, typography = chromeTypography(family), shapes = roundShapes()) {
            // Text outside a Surface would keep the default black content colour: dark on dark in every dark theme.
            CompositionLocalProvider(androidx.compose.material3.LocalContentColor provides scheme.onSurface, content = content)
        }
    }
}

/** A height made for one line of text at the normal size: it grows with the font size of the device. */
@Composable
internal fun textDp(dp: Int) = (dp * androidx.compose.ui.platform.LocalDensity.current.fontScale.coerceAtLeast(1f)).dp

/** Material3 shape scale: generous corners everywhere (menus, dialogs, fields, cards, sheets). */
private fun roundShapes() = androidx.compose.material3.Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_SMALL_DP.dp),
    medium = RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_MEDIUM_DP.dp),
    large = RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_LARGE_DP.dp),
    extraLarge = RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_LARGE_DP.dp),
)

private fun chromeTypography(family: androidx.compose.ui.text.font.FontFamily): androidx.compose.material3.Typography {
    val base = androidx.compose.material3.Typography()
    return base.copy(
        displayLarge = base.displayLarge.copy(fontFamily = family),
        displayMedium = base.displayMedium.copy(fontFamily = family),
        displaySmall = base.displaySmall.copy(fontFamily = family),
        headlineLarge = base.headlineLarge.copy(fontFamily = family),
        headlineMedium = base.headlineMedium.copy(fontFamily = family),
        headlineSmall = base.headlineSmall.copy(fontFamily = family),
        titleLarge = base.titleLarge.copy(fontFamily = family),
        titleMedium = base.titleMedium.copy(fontFamily = family),
        titleSmall = base.titleSmall.copy(fontFamily = family),
        bodyLarge = base.bodyLarge.copy(fontFamily = family),
        bodyMedium = base.bodyMedium.copy(fontFamily = family),
        bodySmall = base.bodySmall.copy(fontFamily = family),
        labelLarge = base.labelLarge.copy(fontFamily = family),
        labelMedium = base.labelMedium.copy(fontFamily = family),
        labelSmall = base.labelSmall.copy(fontFamily = family),
    )
}

@Composable
fun FaNotesScreen(
    model: FaNotesViewModel,
    onOpenVault: () -> Unit,
    onImportPdf: () -> Unit,
    onImportPdfIn: (String) -> Unit = {},
    onImportBook: (String) -> Unit = {},
    onImportImage: () -> Unit,
    onImportIcs: () -> Unit,
    onExportIcs: () -> Unit,
    onExportPdf: () -> Unit,
    onImportSheet: () -> Unit,
    onDownload: () -> Unit,
    worksheetImport: Boolean = false,
    onDismissWorksheet: () -> Unit = {},
) {
    val tree by model.tree.collectAsStateWithLifecycle()
    val newPaths by model.newPaths.collectAsStateWithLifecycle()
    val open by model.open.collectAsStateWithLifecycle()
    val tool by model.tool.collectAsStateWithLifecycle()
    val style by model.style.collectAsStateWithLifecycle()
    val finger by model.fingerDraws.collectAsStateWithLifecycle()
    val showText by model.showText.collectAsStateWithLifecycle()
    val showList by model.showList.collectAsStateWithLifecycle()
    val sidebarOpen by model.sidebarOpen.collectAsStateWithLifecycle()
    val inspectorOpen by model.inspectorOpen.collectAsStateWithLifecycle()
    val markdown by model.markdown.collectAsStateWithLifecycle()
    val settledText by model.settledMarkdown.collectAsStateWithLifecycle()
    val sync by model.sync.collectAsStateWithLifecycle()
    val message by model.message.collectAsStateWithLifecycle()
    val backdrop by model.backdrop.collectAsStateWithLifecycle()
    val token by model.canvasToken.collectAsStateWithLifecycle()
    val vaultLabel by model.vaultLabel.collectAsStateWithLifecycle()
    val destination by model.destination.collectAsStateWithLifecycle()
    val tabs by model.openTabs.collectAsStateWithLifecycle()
    val tagIndex by model.tagIndex.collectAsStateWithLifecycle()
    val tagFilter by model.tagFilter.collectAsStateWithLifecycle()
    val pinned by model.pinnedTabs.collectAsStateWithLifecycle()
    val trail by model.noteTrail.collectAsStateWithLifecycle()
    val editorMenuId by model.editorMenu.collectAsStateWithLifecycle()
    val penCardOpen by model.penCardOpen.collectAsStateWithLifecycle()
    val rawDesk by model.deskSettings.collectAsStateWithLifecycle()
    val spellingLanguage by model.spellingLanguage.collectAsStateWithLifecycle()
    val css by model.customCss.collectAsStateWithLifecycle()
    val desk = ch.fasrv.fanotes.desk.deskWithCustomCss(rawDesk, css)
    val chrome = ch.fasrv.fanotes.desk.parseCustomChrome(css)
    val split by model.splitPath.collectAsStateWithLifecycle()
    val unloaded by model.unloaded.collectAsStateWithLifecycle()
    // The note in the main view, also one that is shown without its handwriting.
    val shownPath = open?.path ?: unloaded?.path
    val unsaved by model.unsaved.collectAsStateWithLifecycle()
    val savePhase by model.savePhase.collectAsStateWithLifecycle()
    val splitUnsaved by model.splitUnsaved.collectAsStateWithLifecycle()
    val palette by model.paletteOpen.collectAsStateWithLifecycle()
    val paletteNotes by model.paletteNotes.collectAsStateWithLifecycle()
    val bugReportOpen by model.bugReportOpen.collectAsStateWithLifecycle()
    val workRequestsOpen by model.workRequestsOpen.collectAsStateWithLifecycle()
    val historyOpen by model.historyOpen.collectAsStateWithLifecycle()
    val aiOpen by model.aiOpen.collectAsStateWithLifecycle()
    val settingsOpen by model.settingsOpen.collectAsStateWithLifecycle()
    val confirm by model.confirmRequest.collectAsStateWithLifecycle()
    val linkPlacing by model.linkPlacing.collectAsStateWithLifecycle()
    val textFieldPlacing by model.textFieldPlacing.collectAsStateWithLifecycle()
    val placingSection by model.placingSection.collectAsStateWithLifecycle()
    val linkSelected by model.linkSelected.collectAsStateWithLifecycle()
    val gotoLine by model.gotoLineInput.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var firstRun by remember { mutableStateOf(desk["welcomed"] != "yes") }
    var firstDraft by remember { mutableStateOf(ch.fasrv.fanotes.desk.firstRunStart()) }
    var editingBox by remember { mutableStateOf<String?>(null) }
    val editWorksheetBox = { id: String ->
        editingBox = id
    }
    // The same for the box on a worksheet: a panel or another screen that opens over the note finishes it.
    LaunchedEffect(destination, editorMenuId) { if (destination != "notes" || editorMenuId != null) editingBox = null }
    var syncOpen by remember { mutableStateOf(false) }
    var createNote by remember { mutableStateOf(false) }
    var createFolder by remember { mutableStateOf(false) }
    var createParent by remember { mutableStateOf("") }
    var renaming by remember { mutableStateOf<Pair<String, String>?>(null) }
    var moving by remember { mutableStateOf<String?>(null) }
    var movingMany by remember { mutableStateOf<List<String>?>(null) }
    var syncPending by remember { mutableStateOf(false) }
    var mathOpen by remember { mutableStateOf(false) }
    val textHandOpen by model.textHandOpen.collectAsStateWithLifecycle()
    val glyphSamples by model.glyphSamples.collectAsStateWithLifecycle()
    val handwritingLearning by model.handwritingLearning.collectAsStateWithLifecycle()
    var mathInput by remember { mutableStateOf("") }
    var mathOutput by remember { mutableStateOf("") }
    var mathOk by remember { mutableStateOf(false) }
    val undoTrash by model.undoTrash.collectAsStateWithLifecycle()
    val listUndo by model.listUndo.collectAsStateWithLifecycle()
    val trashOpen by model.trashOpen.collectAsStateWithLifecycle()
    val trashItems by model.trashItems.collectAsStateWithLifecycle()
    val windowConfig = LocalConfiguration.current
    val widthClass = ch.fasrv.fanotes.desk.widthClass(windowConfig.screenWidthDp)
    val focus = desk["focus"] == "on"
    // The file sidebar is a permanent column only on the browse screen; with a note open it is a drawer.
    val wide = ch.fasrv.fanotes.desk.sidebarPermanent(widthClass, shownPath != null, destination, focus)
    val touch = LocalTouch.current
    var tabsOpen by remember { mutableStateOf(false) }
    var statusOpen by remember { mutableStateOf(false) }
    LaunchedEffect(tabs.isEmpty()) { if (tabs.isEmpty()) tabsOpen = false }
    val toggleSidebar: () -> Unit = {
        if (wide) model.setSidebarOpen(!sidebarOpen) else model.setDrawerOpen(!showList)
    }
    var sidebarLive by remember { mutableStateOf<Int?>(null) }
    var panelLive by remember { mutableStateOf<Int?>(null) }
    val signedIn = sync.account != null
    val syncText = if (syncPending && sync.status != SyncStatus.SYNCING) ui("Startet…") else syncDetail(sync)
    LaunchedEffect(sync.status) {
        if (sync.status == SyncStatus.SYNCING) syncPending = false
    }

    LaunchedEffect(Unit) {
        model.checkUpdateOnStart(desk)
    }

    // New files from outside: look again on resume and every 60 s while the app is in front (slow
    // rescans back off, see RescanPolicy).
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner, model) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.RESUMED) {
            // Every resume rescans once; after a slow scan the timer stays off until the next resume.
            model.rescanTree()
            while (true) {
                kotlinx.coroutines.delay(model.rescanPolicy.intervalMs)
                if (model.rescanPolicy.resumeOnly) break
                model.rescanTree()
            }
        }
    }

    var seenSignedIn by remember { mutableStateOf(false) }
    LaunchedEffect(signedIn) {
        // Background sync is a periodic WorkManager job while signed in (no always-on foreground service, B-6).
        // Sign-out cancels it; the session is still loading when the screen first appears, which is not a sign-out.
        if (signedIn) {
            seenSignedIn = true
            SyncWork.schedule(context.applicationContext)
        } else if (seenSignedIn) {
            SyncWork.cancel(context.applicationContext)
        }
    }

    fun requestSync() {
        if (sync.account == null) syncOpen = true
        else {
            syncPending = true
            model.syncNow()
        }
    }

    fun copyWikiLink(path: String) {
        val link = ch.fasrv.fanotes.vault.wikiLinkForNote(path)
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        clipboard?.setPrimaryClip(ClipData.newPlainText("Wiki-Link", link))
        model.message.value = ch.fasrv.fanotes.vault.WIKI_LINK_COPIED
        if (model.message.value != "Wiki-Link kopiert.") model.message.value = "Wiki-Link kopiert."
    }

    fun copyOpenWikiLink() {
        val path = open?.path ?: return
        if (path.isEmpty()) return
        copyWikiLink(path)
    }

    fun toggleOpenTask() {
        val note = open
        if (note == null || note.kind != NoteKind.MARKDOWN) {
            model.message.value = "Öffne eine Notiz, um die Aufgabe umzuschalten."
            return
        }
        if (!showText) {
            model.message.value = "Wechsle zur Tastatur, um Text einzufügen."
            return
        }
        model.requestToggleTask()
    }

    fun revealOpenNote() {
        val path = open?.path
        if (path == null) {
            model.message.value = "Öffne zuerst eine Notiz."
        } else if (!model.selectedFolderVault()) {
            model.message.value = "Diese Notiz liegt im Tablet-Vault und hat keinen Ordner im Dateimanager."
        } else {
            val uri = model.revealInFolder(path)
            if (uri == null) {
                model.message.value = "Der Eintrag wurde nicht gefunden."
            } else {
                val intent = Intent(Intent.ACTION_VIEW).setData(uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                runCatching { context.startActivity(intent) }.onFailure {
                    model.message.value = "Der Dateimanager konnte den Eintrag nicht öffnen."
                }
            }
        }
    }

    fun runDeskShortcut(id: String) {
        when (id) {
            "tab-next" -> model.cycleTabs(1)
            "tab-prev" -> model.cycleTabs(-1)
            "close-tab" -> model.closeCurrentTab()
            "close-all-tabs" -> model.closeTabs("all")
            "palette" -> model.showPalette(notes = false)
            "back" -> dispatchCommandPlatform(context, model, model.performDesktopCommand("nav-back"), onImportPdf, onImportSheet, onExportPdf, onDownload, ::revealOpenNote)
            "forward" -> dispatchCommandPlatform(context, model, model.performDesktopCommand("nav-forward"), onImportPdf, onImportSheet, onExportPdf, onDownload, ::revealOpenNote)
            "stamp" -> dispatchCommandPlatform(context, model, model.performDesktopCommand("insert-date"), onImportPdf, onImportSheet, onExportPdf, onDownload, ::revealOpenNote)
            else -> {
                if (id.startsWith("tab-")) id.removePrefix("tab-").toIntOrNull()?.let(model::openTabByDigit)
                else dispatchCommandPlatform(context, model, model.performDesktopCommand(id), onImportPdf, onImportSheet, onExportPdf, onDownload, ::revealOpenNote)
            }
        }
    }
    val view = androidx.compose.ui.platform.LocalView.current
    // Focus mode also hides the system bars; a swipe from the edge shows them for a moment.
    DisposableEffect(focus) {
        val window = view.context.findActivity()?.window
        val controller = window?.let { androidx.core.view.WindowCompat.getInsetsController(it, view) }
        if (focus) {
            controller?.systemBarsBehavior = androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller?.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars())
        }
        onDispose { controller?.show(androidx.core.view.WindowInsetsCompat.Type.systemBars()) }
    }
    var keepScreenAwake by remember { mutableStateOf(false) }
    LaunchedEffect(showText) {
        if (showText) {
            keepScreenAwake = false
            return@LaunchedEffect
        }
        model.notePenActivity()
        while (true) {
            val now = System.currentTimeMillis()
            val until = model.penAwakeUntilMs
            val stay = until > now
            if (stay != keepScreenAwake) keepScreenAwake = stay
            val wait = if (stay) (until - now).coerceIn(500L, 30_000L) else 1_000L
            kotlinx.coroutines.delay(wait)
        }
    }
    DisposableEffect(keepScreenAwake) {
        val window = view.context.findActivity()?.window
        if (keepScreenAwake) window?.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window?.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose { window?.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    }
    val currentEscapeLayer: () -> ch.fasrv.fanotes.desk.EscapeLayer = {
        ch.fasrv.fanotes.desk.EscapeLayer(
            confirm = confirm != null,
            bugReport = bugReportOpen,
            workRequests = workRequestsOpen,
            history = historyOpen,
            gotoLine = gotoLine != null,
            math = mathOpen,
            handwriting = textHandOpen,
            textBox = editingBox != null,
            firstRun = firstRun,
            sync = syncOpen,
            createNote = createNote,
            createFolder = createFolder,
            renaming = renaming != null,
            moving = moving != null,
            placingText = textFieldPlacing,
            placingLink = linkPlacing,
            placingSection = placingSection,
            selectedLink = linkSelected,
            worksheetImport = worksheetImport,
            palette = palette,
            ai = aiOpen,
            settings = settingsOpen,
            destination = destination,
            editorMenu = editorMenuId != null && open?.path != null,
            penCard = penCardOpen && open?.path != null,
            selection = model.session.selection.isNotEmpty(),
            sheet = model.sheetAdjusted.value && !showText,
            pen = !showText,
            focus = focus,
                )
    }
    val dismissLayer: (String) -> Unit = { target ->
        when (target) {
            "confirm" -> model.dismissConfirm()
            "bug-report" -> model.closeBugReport()
            "work-requests" -> model.closeWorkRequests()
            "history" -> model.closeHistory()
            "goto-line" -> model.closeGotoLine()
            "math" -> mathOpen = false
            "handwriting" -> model.closeTextHand()
            "text-box" -> editingBox = null
            "first-run" -> {
                // Back and Escape go one step back; only on the first step do they skip the setup (B-7).
                val earlier = ch.fasrv.fanotes.desk.firstRunBack(firstDraft)
                if (earlier != null) {
                    firstDraft = earlier
                } else {
                    firstRun = false
                    model.updateDesk("welcomed", "yes")
                }
            }
            "sync" -> syncOpen = false
            "create-note" -> {
                createNote = false
                createParent = ""
            }
            "create-folder" -> {
                createFolder = false
                createParent = ""
            }
            "rename" -> renaming = null
            "move" -> moving = null
            "placing-text" -> model.cancelTextFieldPlacement()
            "placing-link", "selected-link" -> model.requestClearLink()
            "placing-section" -> model.setPlacingSection(false)
            "worksheet" -> onDismissWorksheet()
            "palette" -> model.paletteOpen.value = false
            "search", "calendar", "tasks", "overview" -> model.showDestination("notes")
            "settings" -> {
                model.closeSettings()
                if (destination == "settings") model.showDestination("notes")
            }
            "ai" -> {
                model.closeAi()
                if (destination == "ai") model.showDestination("notes")
            }
            "selection" -> {
                model.session.clearSelection()
                model.message.value = ch.fasrv.fanotes.ink.SELECT_CLEARED_NOTICE
            }
            "sheet" -> model.resetSheet()
            "pen" -> model.showText.value = true
            "focus" -> model.updateDesk("focus", "off")
            "destination" -> model.showDestination("notes")
            "tabs" -> tabsOpen = false
            "editor-menu" -> model.openEditorMenu(null)
            "pen-card" -> model.closePenCard?.invoke()
            "history-back" -> model.navigateHistory(-1)
        }
    }
    // Escape empties a find field first, as on the desktop, and closes the bar the next time.
    val dismissByEscape: (String) -> Unit = { target ->
        when {
            target != "editor-menu" -> dismissLayer(target)
            editorMenuId == "search" && model.noteSearchQuery.value.isNotEmpty() -> model.updateNoteSearch("")
            (editorMenuId == "search" || editorMenuId == "pdf-search") && model.pdfSearchQuery.value.isNotEmpty() -> model.updatePdfSearch("")
            else -> dismissLayer(target)
        }
    }
    val activity = LocalContext.current.findActivity() as? MainActivity
    androidx.compose.runtime.SideEffect {
        activity?.closePagePanel = {
            val target = ch.fasrv.fanotes.desk.escapeDismisses(currentEscapeLayer())?.takeIf { it == "editor-menu" || it == "pen-card" }
            target?.let(dismissByEscape)
            target != null
        }
        activity?.pageKeys?.let { keys ->
            keys.shown = { shownPath to split }
            keys.opening = model::anotherNoteOpens
            keys.asked = { model.notesAsked }
            keys.typedFor = model::typedFor
            keys.opened = { model.shownPage }
            keys.nothingOver = {
                val open = currentEscapeLayer().copy(selection = false, selectedLink = false, sheet = false, pen = false, focus = false)
                open == ch.fasrv.fanotes.desk.EscapeLayer() && !tabsOpen && !statusOpen && !trashOpen &&
                    movingMany == null && !model.aiAreaSelecting.value
            }
            keys.pageInFront = { (wide || !showList) && keys.nothingOver() }
        }
    }
    val chromeBackground = ch.fasrv.fanotes.desk.workspaceBackground(desk["background"])
    val compact = ch.fasrv.fanotes.desk.compactChrome(desk["compact"])
    val glass = ch.fasrv.fanotes.desk.glassChrome(desk["glass"])
    Column(
        Modifier
            .fillMaxSize()
            .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                if (event.key == Key.Escape && !event.isCtrlPressed && !event.isAltPressed && !event.isMetaPressed) {
                    // The area frame for the AI lies over everything on the page: Escape ends it first.
                    if (model.aiAreaSelecting.value) {
                        model.cancelAiArea()
                        return@onPreviewKeyEvent true
                    }
                    val target = ch.fasrv.fanotes.desk.escapeDismisses(currentEscapeLayer()) ?: return@onPreviewKeyEvent false
                    dismissByEscape(target)
                    return@onPreviewKeyEvent true
                }
                val name = when (event.key) {
                    Key.Tab -> "tab"
                    Key.DirectionLeft -> "left"
                    Key.DirectionRight -> "right"
                    Key.T -> "t"
                    Key.O -> "o"
                    Key.Backslash -> "\\"
                    Key.W -> "w"
                    Key.S -> "s"
                    Key.P -> "p"
                    Key.F -> "f"
                    Key.A -> "a"
                    Key.B -> "b"
                    Key.I -> "i"
                    Key.N -> "n"
                    Key.Comma -> ","
                    Key.E -> "e"
                    Key.D -> "d"
                    Key.Enter, Key.NumPadEnter -> "enter"
                    Key.One -> "1"
                    Key.Two -> "2"
                    Key.Three -> "3"
                    Key.Four -> "4"
                    Key.Five -> "5"
                    Key.Six -> "6"
                    Key.Seven -> "7"
                    Key.Eight -> "8"
                    Key.Nine -> "9"
                    else -> return@onPreviewKeyEvent false
                }
                val command = ch.fasrv.fanotes.desk.deskShortcut(
                    event.isCtrlPressed,
                    event.isShiftPressed,
                    event.isAltPressed,
                    event.isMetaPressed,
                    name,
                ) ?: return@onPreviewKeyEvent false
                runDeskShortcut(command)
                true
            }
            .workspaceBackdrop(
                chromeBackground,
                MaterialTheme.colorScheme.background,
                MaterialTheme.colorScheme.primary,
                MaterialTheme.colorScheme.secondary,
            )
            // Edge-to-edge: keep the chrome clear of system bars, cutouts and the keyboard.
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        val tabsContent: @Composable () -> Unit = {
                NoteTabs(
                    tabs,
                    shownPath,
                    pinned,
                    canGoBack(trail),
                    canGoForward(trail),
                    { tabsOpen = false; model.openPath(it); model.showDestination("notes") },
                    { model.closeTab(it) },
                    { model.navigateHistory(-1) },
                    { model.navigateHistory(1) },
                    { model.openInSplit(it) },
                    split,
                    buildSet {
                        val active = shownPath
                        val right = split
                        tabs.forEach { path ->
                            if (ch.fasrv.fanotes.desk.tabShowsUnsaved(path, active, right, unsaved, splitUnsaved)) add(path)
                        }
                    },
                    { from, to, side -> model.moveOpenTab(from, to, side) },
                    { model.togglePinTab(it) },
                    { anchor, scope -> model.closeTabs(scope, anchor) },
                    { path ->
                        val copied = runCatching {
                            context.getSystemService(ClipboardManager::class.java)
                                .setPrimaryClip(ClipData.newPlainText("Pfad", path))
                        }.isSuccess
                        model.message.value = if (copied) "Pfad kopiert." else "Der Pfad konnte nicht kopiert werden."
                    },
                    { path ->
                        if (!model.selectedFolderVault()) {
                            model.message.value = "Diese Notiz liegt im Tablet-Vault und hat keinen Ordner im Dateimanager."
                        } else {
                            val uri = model.revealInFolder(path)
                            if (uri == null) {
                                model.message.value = "Der Eintrag wurde nicht gefunden."
                            } else {
                                val intent = Intent(Intent.ACTION_VIEW).setData(uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                runCatching { context.startActivity(intent) }.onFailure {
                                    model.message.value = "Der Dateimanager konnte den Eintrag nicht öffnen."
                                }
                            }
                        }
                    },
                )
        }
        val crumbs = if (ch.fasrv.fanotes.desk.statusShowsPath(destination) && shownPath != null) breadcrumbsFor(shownPath) else emptyList()
        val barTitle = when {
            destination == "notes" || destination == "search" -> crumbs.lastOrNull { it.isNote }?.label ?: "FaNotes"
            else -> ch.fasrv.fanotes.desk.ChromeText.ui(
                (ch.fasrv.fanotes.desk.RIBBON_PRIMARY + ch.fasrv.fanotes.desk.RIBBON_TOOLS).firstOrNull { it.id == destination }?.label ?: "FaNotes",
            )
        }
        // A note open on the notes/search screen: the top row is drawn over the page, pen tools in its middle.
        val overlayBar = !focus && open?.path != null && (destination == "notes" || destination == "search")
        val topBar: @Composable (Modifier) -> Unit = { barModifier ->
            CompactTopBar(
                modifier = barModifier,
                overlay = overlayBar,
                destination = destination,
                title = barTitle,
                noteOpen = open?.path != null,
                penOpen = !showText,
                aiOpen = aiOpen,
                tabCount = tabs.size,
                tabsOpen = tabsOpen,
                saveLabel = if (open?.path != null) ch.fasrv.fanotes.desk.statusSaveLabel(savePhase) else "",
                canBack = canGoBack(trail),
                canForward = canGoForward(trail),
                syncText = syncText,
                syncState = sync,
                conflicts = sync.conflicts.size,
                onMenu = toggleSidebar,
                onTabs = { tabsOpen = !tabsOpen },
                onSearch = { model.showDestination("search") },
                onFocus = { model.updateDesk("focus", "on") },
                onSave = { model.saveFromShortcut() },
                onDestination = { tabsOpen = false; model.showDestination(it) },
                onPalette = { model.showPalette(notes = false) },
                onPen = { model.togglePen(); model.showDestination("notes") },
                onBack = { model.navigateHistory(-1) },
                onForward = { model.navigateHistory(1) },
                onStatus = { statusOpen = true },
            )
        }
        if (!focus && !overlayBar) topBar(Modifier)
        val panels = ch.fasrv.fanotes.desk.adaptivePanels(
            width = when {
                wide -> ch.fasrv.fanotes.desk.WidthClass.EXPANDED
                widthClass == ch.fasrv.fanotes.desk.WidthClass.EXPANDED -> ch.fasrv.fanotes.desk.WidthClass.MEDIUM
                else -> widthClass
            },
            focus = focus,
            notes = ch.fasrv.fanotes.desk.workspaceKeepsNoteChrome(destination),
            sidebarOpen = sidebarOpen,
            drawerOpen = showList,
            inspectorOpen = inspectorOpen,
            outlineEnabled = desk["outline"] != "off",
        )
        val sidebarSavedDp = chrome.sidebarDp ?: ch.fasrv.fanotes.desk.sidebarWidthDp(desk["sidebar-width"])
        val sidebarDp = sidebarLive ?: sidebarSavedDp
        val panelSavedDp = chrome.panelDp ?: ch.fasrv.fanotes.desk.rightPanelWidthDp(desk["panel-width"])
        val panelDp = panelLive ?: panelSavedDp
        val pinnedSidebar = panels.sidebarMode == ch.fasrv.fanotes.desk.SidebarMode.PINNED && panels.sidebarVisible
        val drawerShown = panels.sidebarMode == ch.fasrv.fanotes.desk.SidebarMode.DRAWER && panels.sidebarVisible
        // The split follows the room the note area really has unless the user chose a direction.
        val splitRowsNow = ch.fasrv.fanotes.desk.splitRowsFor(
            desk["split-orientation"],
            windowConfig.screenWidthDp - (if (pinnedSidebar) sidebarDp else 0) - (if (panels.inspectorInline) panelDp else 0),
            windowConfig.screenHeightDp - 150,
        )
        LaunchedEffect(splitRowsNow) { model.splitRowsAuto.value = splitRowsNow }
        // System Back (and the predictive back gesture) closes what Escape closes, then the other full-screen
        // destinations, the tab strip, the More panel and focus mode, and walks the note history. Only when nothing
        // is left does the system leave the app. Registered before the drawer handler, which therefore wins.
        val backTarget = ch.fasrv.fanotes.desk.backDismisses(
            ch.fasrv.fanotes.desk.BackLayer(currentEscapeLayer(), tabsOpen, canGoBack(trail)),
        )
        androidx.activity.compose.BackHandler(enabled = backTarget != null) { backTarget?.let(dismissLayer) }
        androidx.activity.compose.BackHandler(enabled = drawerShown || panels.inspectorOverlay) {
            // Back ends a renaming without saving it; the list stays open.
            if (renaming != null) renaming = null else if (drawerShown) model.setDrawerOpen(false) else model.toggleInspector()
        }
        androidx.activity.compose.BackHandler(enabled = model.aiAreaSelecting.collectAsStateWithLifecycle().value) { model.cancelAiArea() }
        val treeSortMode = ch.fasrv.fanotes.vault.treeSortMode(desk["tree-sort"])
        val sidebarPane: @Composable (Modifier) -> Unit = { paneModifier ->
                CompositionLocalProvider(LocalNewPaths provides ch.fasrv.fanotes.vault.withParentFolders(newPaths)) {
                VaultPane(
                    modifier = paneModifier,
                    tree = remember(tree, tagFilter, tagIndex, treeSortMode) {
                        ch.fasrv.fanotes.vault.sortVaultTree(filterVaultByTag(tree, tagFilter, tagIndex), treeSortMode)
                    },
                    treeSort = treeSortMode,
                    onToggleTreeSort = {
                        model.updateDesk("tree-sort", if (treeSortMode == ch.fasrv.fanotes.vault.TREE_SORT_MODIFIED) "name" else ch.fasrv.fanotes.vault.TREE_SORT_MODIFIED)
                    },
                    tags = collectVaultTags(tagIndex.values.map { noteTags -> noteTags.joinToString(" ") { "#$it" } }),
                    tagFilter = tagFilter,
                    onToggleTag = { model.toggleTagFilter(it) },
                    searchQuery = model.searchQuery.collectAsStateWithLifecycle().value,
                    onSearchQuery = { model.searchVaultText(it) },
                    onOpenSearch = { model.showDestination("search") },
                    searchOpen = destination == "search",
                    selected = shownPath,
                    splitPath = split,
                    vaultLabel = vaultLabel,
                    syncLabel = syncText,
                    onOpen = { model.openPath(it) },
                    onSync = { requestSync() },
                    onCreateNote = { createParent = model.defaultCreateFolder(); createNote = true },
                    onQuickNote = { model.createNoteIn(model.defaultCreateFolder()) },
                    onCreateFolder = { createParent = ""; createFolder = true },
                    onImportPdf = onImportPdf,
                    onImportImage = onImportImage,
                    onImportSheet = onImportSheet,
                    onOpenVault = onOpenVault,
                    onPrivateVault = { model.usePrivateVault() },
                    onDelete = { path, folder, name -> model.askDelete(path, folder, name) },
                    onDuplicate = { model.duplicateNote(it) },
                    onRename = { path, name -> renaming = path to name },
                    renamingPath = renaming?.first,
                    onCommitRename = { path, name ->
                        // Escape and Back end the renaming from outside. The field then loses the focus as it goes, and
                        // that must not save the half-typed name.
                        if (renaming != null) {
                            if (renaming?.first == path) renaming = null
                            model.rename(path, name)
                        }
                    },
                    onCancelRename = { renaming = null },
                    onMove = { moving = it },
                    onOpenTrash = { model.openTrash() },
                    onMoveMany = { movingMany = it },
                    onDeleteMany = { model.askDeleteEntries(it) },
                    onDrop = { path, folder, dest -> model.dropTreeEntry(path, folder, dest) },
                    localFolders = syncPrefixesFromSetting(desk["sync-excluded"]),
                    onToggleLocal = { model.toggleLocalFolder(it) },
                    colors = model.folderColors.collectAsStateWithLifecycle().value,
                    onFolderColor = { path, color -> model.setFolderColor(path, color) },
                    expanded = model.expandedFolders.collectAsStateWithLifecycle().value,
                    onToggleFolder = { model.toggleFolder(it) },
                    onToggleFolders = { model.toggleAllFolders() },
                    onCopyWiki = { path -> copyWikiLink(path) },
                    onSetFolderExpanded = { path, open -> model.setFolderExpanded(path, open) },
                    onOpenSplit = { model.openInSplit(it) },
                    onCreateNoteIn = { model.createNoteIn(it) },
                    onCreateFolderIn = { model.createFolderIn(it) },
                    bookFolders = model.books.collectAsStateWithLifecycle().value.map { it.subjectPath }.toSet(),
                    onImportPdfIn = onImportPdfIn,
                    onImportBook = onImportBook,
                    onDetachBook = { model.detachSubjectBook(it) },
                    compact = compact,
                    rowHeightDp = chrome.rowHeightDp,
                    radiusDp = chrome.radiusDp ?: 16,
                    conflicts = sync.conflicts,
                    onResolve = { conflict, choice -> model.resolveConflict(conflict, choice) },
                    onCollapse = { if (wide) model.setSidebarOpen(false) else model.setDrawerOpen(false) },
                )
                }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
        Row(Modifier.fillMaxSize()) {
            if (pinnedSidebar) {
                sidebarPane(Modifier.width(sidebarDp.dp).fillMaxHeight())
                if (chrome.sidebarDp == null) {
                    PanelResizeHandle(
                        startDp = sidebarDp,
                        growsRight = true,
                        description = ui("Seitenleiste verbreitern"),
                        hitDp = ch.fasrv.fanotes.desk.panelHandleHitDp(touch.large),
                        onResize = { sidebarLive = ch.fasrv.fanotes.desk.clampSidebarDp(it) },
                        onCommit = {
                            sidebarLive?.let { model.updateDesk("sidebar-width", it.toString()) }
                            sidebarLive = null
                        },
                        modifier = Modifier.zIndex(1f),
                    )
                }
            }
            if (panels.noteVisible) {
                if (destination != "notes" && destination != "search") {
                    Box(Modifier.weight(1f).fillMaxHeight()) {
                        when (destination) {
                            "tasks" -> HomeworkScreen(model)
                            "calendar" -> CalendarScreen(model, { model.openPath(it); model.showDestination("notes") }, onImportIcs, onExportIcs)
                            "overview" -> OverviewScreen(
                                model,
                                onOpen = { model.openPath(it); model.showDestination("notes") },
                                onCreate = { createParent = model.defaultCreateFolder(); createNote = true; model.showDestination("notes") },
                                onClose = { model.showDestination("notes") },
                            )
                            "cards" -> CardsScreen(model)
                            "books" -> BooksScreen(model) { model.openPath(it); model.showDestination("notes") }
                            "history" -> HistoryScreen(model)
                            "study" -> StudyScreen(model)
                            "conflicts" -> ConflictScreen(model) { model.showDestination("notes") }
                        }
                    }
                } else {
                    val book by model.bookPane.collectAsStateWithLifecycle()
                    val bookShown by model.bookOpen.collectAsStateWithLifecycle()
                    val bookPlacement = desk["book-placement"].orEmpty().ifBlank { "rechts" }
                    val bookPolicy = ch.fasrv.fanotes.desk.subjectBookViewPolicy(book != null, bookShown, bookPlacement)
                    val showBook = bookPolicy.paneVisible && bookPlacement != "popout"
                    val openBook = { path: String -> model.openPath(path); model.showDestination("notes") }
                    if (showBook && bookPlacement == "links") {
                        BookPane(model, Modifier.width(280.dp).fillMaxHeight(), openBook)
                    }
                    val splitRows = split != null && splitRowsNow
                    if (showBook && (bookPlacement == "oben" || bookPlacement == "unten")) {
                        Column(Modifier.weight(1f).fillMaxHeight()) {
                            if (bookPlacement == "oben") BookPane(model, Modifier.height(220.dp).fillMaxWidth(), openBook)
                            NoteWithSplit(
                            splitRows,
                            ch.fasrv.fanotes.desk.splitRatioFromSetting(desk["split-ratio"]),
                            { model.setSplitRatio(it) },
                            model, tool, style, finger, Modifier.weight(1f).fillMaxHeight(),
                        ) {
                                NotePage(
                                    model, tool, style, finger, showText, markdown, backdrop, token, open?.path, syncText,
                                    syncPending || sync.status == SyncStatus.SYNCING, { requestSync() }, toggleSidebar,
                                    editWorksheetBox, editingBox, { editingBox = null }, { mathOpen = true }, it.clipToBounds(),
                                    showRelations = !(panels.inspectorInline || panels.inspectorOverlay),
                                    onExportPdf = onExportPdf,
                                    onImportSheet = onImportSheet,
                                    onImportPdf = onImportPdf,
                                    onCreateNote = { createParent = model.defaultCreateFolder(); createNote = true },
                                    onPalette = { model.showPalette(notes = false) },
                                    onDownload = onDownload,
                                    onDeskShortcut = ::runDeskShortcut,
                                )
                            }
                            if (bookPlacement == "unten") BookPane(model, Modifier.height(220.dp).fillMaxWidth(), openBook)
                        }
                    } else {
                        NoteWithSplit(
                            splitRows,
                            ch.fasrv.fanotes.desk.splitRatioFromSetting(desk["split-ratio"]),
                            { model.setSplitRatio(it) },
                            model, tool, style, finger, Modifier.weight(1f).fillMaxHeight(),
                        ) {
                            NotePage(
                                model, tool, style, finger, showText, markdown, backdrop, token, open?.path, syncText,
                                syncPending || sync.status == SyncStatus.SYNCING, { requestSync() }, toggleSidebar,
                                editWorksheetBox, editingBox, { editingBox = null }, { mathOpen = true }, it.clipToBounds(),
                                showRelations = !(panels.inspectorInline || panels.inspectorOverlay),
                                onExportPdf = onExportPdf,
                                onImportSheet = onImportSheet,
                                onImportPdf = onImportPdf,
                                onCreateNote = { createParent = model.defaultCreateFolder(); createNote = true },
                                onPalette = { model.showPalette(notes = false) },
                                onDownload = onDownload,
                                onDeskShortcut = ::runDeskShortcut,
                            )
                        }
                    }
                    if (showBook && bookPlacement == "rechts") {
                        BookPane(model, Modifier.width(280.dp).fillMaxHeight(), openBook)
                    }
                }
                if (panels.inspectorInline) {
                    if (chrome.panelDp == null) {
                        PanelResizeHandle(
                            startDp = panelDp,
                            growsRight = false,
                            description = ui("Informationsleiste verbreitern"),
                            hitDp = ch.fasrv.fanotes.desk.panelHandleHitDp(touch.large),
                            onResize = { panelLive = ch.fasrv.fanotes.desk.clampPanelDp(it) },
                            onCommit = {
                                panelLive?.let { model.updateDesk("panel-width", it.toString()) }
                                panelLive = null
                            },
                            modifier = Modifier.zIndex(1f),
                        )
                    }
                    Box(Modifier.width(panelDp.dp).fillMaxHeight()) { Inspector(model) { model.openPath(it) } }
                }
            }
        }
        if (overlayBar) topBar(Modifier.align(Alignment.TopStart))
        val calmDrawer = ch.fasrv.fanotes.desk.reduceMotion(desk["reduce-motion"])
        val drawerScrim = remember { MutableInteractionSource() }
        androidx.compose.animation.AnimatedVisibility(
            visible = drawerShown || panels.inspectorOverlay,
            modifier = Modifier.fillMaxSize(),
            enter = if (calmDrawer) androidx.compose.animation.EnterTransition.None else androidx.compose.animation.fadeIn(),
            exit = if (calmDrawer) androidx.compose.animation.ExitTransition.None else androidx.compose.animation.fadeOut(),
        ) {
            Box(
                Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.32f))
                    .clickable(interactionSource = drawerScrim, indication = null) {
                        if (drawerShown) model.setDrawerOpen(false) else model.toggleInspector()
                    },
            )
        }
        androidx.compose.animation.AnimatedVisibility(
            visible = drawerShown,
            modifier = Modifier.align(Alignment.CenterStart),
            enter = if (calmDrawer) androidx.compose.animation.EnterTransition.None else androidx.compose.animation.slideInHorizontally { -it },
            exit = if (calmDrawer) androidx.compose.animation.ExitTransition.None else androidx.compose.animation.slideOutHorizontally { -it },
        ) {
            sidebarPane(
                Modifier
                    .width(ch.fasrv.fanotes.desk.drawerWidthDp(windowConfig.screenWidthDp, sidebarDp).dp)
                    .fillMaxHeight()
                    .padding(top = if (overlayBar) 54.dp else 6.dp, bottom = 6.dp, end = 6.dp)
                    .let { base ->
                        val drawerShape = RoundedCornerShape(topEnd = ch.fasrv.fanotes.desk.SHAPE_LARGE_DP.dp, bottomEnd = ch.fasrv.fanotes.desk.SHAPE_LARGE_DP.dp)
                        base.shadow(16.dp, drawerShape).clip(drawerShape).background(MaterialTheme.colorScheme.surface)
                    },
            )
        }
        androidx.compose.animation.AnimatedVisibility(
            visible = panels.inspectorOverlay,
            modifier = Modifier.align(Alignment.CenterEnd).padding(top = if (overlayBar) ch.fasrv.fanotes.desk.NOTE_TOP_BAR_DP.dp else 0.dp),
            enter = if (calmDrawer) androidx.compose.animation.EnterTransition.None else androidx.compose.animation.slideInHorizontally { it },
            exit = if (calmDrawer) androidx.compose.animation.ExitTransition.None else androidx.compose.animation.slideOutHorizontally { it },
        ) {
            Box(
                Modifier
                    .width(ch.fasrv.fanotes.desk.drawerWidthDp(windowConfig.screenWidthDp, panelDp).dp)
                    .fillMaxHeight()
                    .background(MaterialTheme.colorScheme.surface),
            ) { Inspector(model) { model.openPath(it) } }
        }
        if (destination == "search") {
            SearchScreen(
                model,
                { model.openPath(it); model.showDestination("notes") },
                {
                    model.searchVaultText("")
                    model.showDestination("notes")
                },
                Modifier
                    .align(Alignment.CenterStart)
                    .padding(top = if (overlayBar) ch.fasrv.fanotes.desk.NOTE_TOP_BAR_DP.dp else 0.dp)
                    .width((chrome.sidebarDp ?: ch.fasrv.fanotes.desk.searchPanelWidthDp(desk["sidebar-width"])).dp)
                    .fillMaxHeight()
                    .directionalSearchShade(),
            )
        }
        if (tabsOpen && !focus) {
            // Scrim under the open-notes card: a tap beside it closes it again.
            Box(
                Modifier
                    .fillMaxSize()
                    .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { tabsOpen = false },
            )
            TabsPanel(Modifier.align(Alignment.TopCenter).padding(top = if (overlayBar) ch.fasrv.fanotes.desk.NOTE_TOP_BAR_DP.dp else 0.dp)) { tabsContent() }
        }
        if (focus) {
            FocusRestoreButton(
                onClick = { model.updateDesk("focus", "off") },
                modifier = Modifier.align(Alignment.TopEnd).padding(10.dp),
            )
        }
            val toast = ch.fasrv.fanotes.desk.userVisibleToast(message)
            LaunchedEffect(message) {
                if (!message.isNullOrBlank() && toast == null) model.message.value = null
                if (message != ch.fasrv.fanotes.vault.TRASH_NOTICE) model.undoTrash.value = null
                if (message != model.listUndo.value?.notice) model.listUndo.value = null
            }
            if (!toast.isNullOrBlank()) {
                FaNotesToast(
                    ch.fasrv.fanotes.desk.ChromeText.ui(toast),
                onDismiss = {
                    model.undoTrash.value = null
                    model.listUndo.value = null
                    model.message.value = null
                },
                actionLabel = if (listUndo?.notice == toast || undoTrash != null && toast == ch.fasrv.fanotes.vault.TRASH_NOTICE) ch.fasrv.fanotes.desk.ChromeText.ui(ch.fasrv.fanotes.vault.TRASH_UNDO) else null,
                onAction = { if (listUndo?.notice == toast) model.undoListChange() else model.undoLastTrash() },
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(
                        end = ch.fasrv.fanotes.desk.TOAST_INSET_END_DP.dp,
                        bottom = ch.fasrv.fanotes.desk.TOAST_INSET_BOTTOM_DP.dp,
                    ),
            )
        }
        }
        val sheetCount = backdrop.filter { it.worksheetId.isNotEmpty() }.distinctBy { it.worksheetId }.size
        if (statusOpen) {
            StatusDialog(
                words = model.wordCountNow(),
                showWords = desk["words"] != "off",
                language = if (rawDesk["spellcheck"] == "off" || !showText || open == null) "" else {
                    val code = if (spellingLanguage == "unknown") ch.fasrv.fanotes.desk.detectNoteLanguage(settledText) else spellingLanguage
                    ch.fasrv.fanotes.desk.statusBarLanguage(
                        code,
                        ch.fasrv.fanotes.desk.ChromeText.language,
                        ch.fasrv.fanotes.desk.ChromeText.catalog,
                        if (code == "mixed") ch.fasrv.fanotes.desk.detectNoteLanguages(settledText) else emptyList(),
                    )?.let { "Aa $it" }.orEmpty()
                },
                syncText = syncText,
                conflicts = sync.conflicts.size,
                saveLabel = ch.fasrv.fanotes.desk.statusSaveLabel(savePhase),
                mode = ch.fasrv.fanotes.desk.ChromeText.ui(
                    ch.fasrv.fanotes.desk.statusModeLabel(
                        destination,
                        noteOpen = open != null,
                        penOpen = !showText,
                        pdf = open?.kind == NoteKind.PDF,
                        worksheets = sheetCount,
                    ),
                ),
                worksheets = ch.fasrv.fanotes.desk.statusWorksheetLabel(sheetCount)?.let { ch.fasrv.fanotes.desk.ChromeText.ui(it) },
                crumbs = if (ch.fasrv.fanotes.desk.statusShowsPath(destination) && shownPath != null) breadcrumbsFor(shownPath) else emptyList(),
                onCrumb = {
                    model.showList.value = true
                    model.sidebarOpen.value = true
                },
                onSync = { if (sync.conflicts.isNotEmpty()) model.showDestination("conflicts") else requestSync() },
                onSave = { model.saveFromShortcut() },
                onDismiss = { statusOpen = false },
            )
        }
    }
    if (palette) {
        val dismissPalette = { model.paletteOpen.value = false }
        androidx.compose.ui.window.Dialog(
            onDismissRequest = dismissPalette,
            properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false),
        ) {
            val scrim = remember { MutableInteractionSource() }
            val card = remember { MutableInteractionSource() }
            Box(
                Modifier
                    .fillMaxSize()
                    .background(Color(ch.fasrv.fanotes.desk.PALETTE_SCRIM))
                    .clickable(interactionSource = scrim, indication = null, onClick = dismissPalette)
                    .imePadding(),
                contentAlignment = Alignment.TopCenter,
            ) {
            Box(
                Modifier
                    .padding(top = ch.fasrv.fanotes.desk.paletteTopDp(LocalConfiguration.current.screenHeightDp).dp)
                    .fillMaxWidth(0.9f)
                    .widthIn(max = ch.fasrv.fanotes.desk.PALETTE_MAX_DP.dp)
                    .clickable(interactionSource = card, indication = null, onClick = {}),
            ) {
            CommandPalette(
                onDismiss = { model.paletteOpen.value = false },
                reduceMotion = ch.fasrv.fanotes.desk.reduceMotion(desk["reduce-motion"]),
                notesOnly = paletteNotes,
                activePath = shownPath,
                rankNotes = { query, limit -> model.rankNotes(query, limit) },
                onOpenNote = { model.openPath(it); model.showDestination("notes") },
                onOpenNoteInSplit = { model.openInSplit(it); model.showDestination("notes") },
                splitOpen = split != null,
                splitRows = model.effectiveSplitRows(),
                focus = desk["focus"] == "on",
                penOpen = !showText,
                storiesEnabled = desk["stories-enabled"] == "on",
                bookOpen = model.bookOpen.collectAsStateWithLifecycle().value,
                workRequests = model.workRequestsAllowed.collectAsStateWithLifecycle().value,
            ) { id ->
                val outcome = model.performDesktopCommand(id)
                dispatchCommandPlatform(context, model, outcome, onImportPdf, onImportSheet, onExportPdf, onDownload, ::revealOpenNote)
            }
            }
            }
        }
    }
    if (aiOpen) AiScreen(model)
    AiActionsSheet(model)
    if (settingsOpen) SettingsScreen(model, { requestSync() }, onOpenVault, { model.usePrivateVault() })
    if (bugReportOpen) BugReportDialog(model)
    NoteInsertDialog(model)
    ShareDialogHost(model)
    if (workRequestsOpen) WorkRequestsDialog(model)
    if (historyOpen) HistoryDialog(
        model,
        themeId = ch.fasrv.fanotes.desk.themePalette(desk["theme"], androidx.compose.foundation.isSystemInDarkTheme()).id,
    )
    RecoveryCopiesHost(model)
    if (trashOpen) {
        TrashDialog(
            trashItems,
            onRestore = { model.restoreTrash(it) },
            onPurge = { model.askPurgeTrash(it) },
            onEmpty = { model.askEmptyTrash() },
            onDismiss = { model.closeTrash() },
        )
    }
    confirm?.let { request ->
        FaNotesConfirmDialog(
            request,
            onConfirm = { model.acceptConfirm() },
            onDismiss = { model.dismissConfirm() },
            glass = glass,
            radiusDp = chrome.radiusDp,
            themeId = ch.fasrv.fanotes.desk.themePalette(desk["theme"], androidx.compose.foundation.isSystemInDarkTheme()).id,
        )
    }
    if (textHandOpen) {
        TextToHandwritingDialog(
            personal = glyphSamples,
            learning = handwritingLearning,
            onLearningEnabled = model::setHandwritingLearning,
            pageWidth = model.session.document.sourceWidth,
            pageHeight = model.session.document.sourceHeight,
            startY = ch.fasrv.fanotes.ink.suggestedHandwritingStartY(model.session.document),
            color = style.color,
            baseWidth = style.baseWidth,
            pressure = style.pressureEnabled,
            onDismiss = { model.closeTextHand() },
            onImport = { model.requestGlyphImport() },
            onClear = { model.clearGlyphSamples() },
            onInsert = { model.insertHandwriting(it) },
        )
    }
    val glyphOpen by model.glyphenWerkOpen.collectAsStateWithLifecycle()
    val addonOpen by model.addonStoreOpen.collectAsStateWithLifecycle()
    val installedAddons by model.installedAddons.collectAsStateWithLifecycle()
    val pendingExport by model.pendingExport.collectAsStateWithLifecycle()
    LaunchedEffect(pendingExport) {
        val export = pendingExport ?: return@LaunchedEffect
        if (export.mime != "application/x-tex") return@LaunchedEffect
        shareLatex(context, export)
        if (model.pendingExport.value == export) model.pendingExport.value = null
    }
    if (glyphOpen) {
        // GlyphenWerk on the tablet: write labelled characters with the pen (import stays available inside).
        GlyphenWerkScreen(model, onDismiss = { model.glyphenWerkOpen.value = false })
    }
    if (addonOpen) {
        PromptCard(
            "Add-on-Store",
            onDismiss = { model.addonStoreOpen.value = false },
            confirmLabel = ch.fasrv.fanotes.desk.ChromeText.ui("Installieren"),
            dismissLabel = ch.fasrv.fanotes.desk.ChromeText.ui("Schliessen"),
            onConfirm = { model.requestAddonImport() },
        ) {
            Text(
                ch.fasrv.fanotes.desk.ChromeText.ui("Ein Add-on-Manifest installieren."),
                fontSize = 12.sp,
                color = LocalStatusInk.current.muted,
                lineHeight = 17.sp,
            )
            if (installedAddons.isEmpty()) {
                Text(ch.fasrv.fanotes.desk.ChromeText.ui("Noch keine Add-ons installiert."), fontSize = 13.sp)
            } else {
                installedAddons.forEach { addon ->
                    Text("${ch.fasrv.fanotes.desk.presentNoteText(addon.name)} ${addon.version}", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
    if (mathOpen) {
        PromptCard(
            ui("Mathe"),
            onDismiss = { mathOpen = false },
            confirmLabel = ui("In die Notiz"),
            confirmEnabled = mathOk,
            dismissLabel = ui("Schließen"),
            onConfirm = {
                if (mathOk) model.insertMath(mathOutput)
                mathOpen = false
            },
        ) {
            Text(ui("Ausrechnen, Vereinfachen, Ausmultiplizieren, Faktorisieren und Gleichungen bis Grad 2."), fontSize = 12.sp, color = LocalStatusInk.current.muted, lineHeight = 17.sp)
            PromptField(mathInput, { mathInput = it }, "Ausdruck", onDone = {})
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(
                    "calculate" to "Ausrechnen",
                    "solve" to "Lösen",
                    "simplify" to "Vereinfachen",
                    "expand" to "Ausmultiplizieren",
                    "factor" to "Faktorisieren",
                ).forEach { (action, label) ->
                    PromptChoice(label) {
                        runCatching { solveMathExpression(mathInput, action) }
                            .onSuccess { result ->
                                mathOk = true
                                mathOutput = result.steps.joinToString("\n") { it.display }
                            }
                            .onFailure { error ->
                                mathOk = false
                                mathOutput = error.message ?: "Der Ausdruck ist ungültig."
                            }
                    }
                }
            }
            if (mathOutput.isNotBlank()) {
                Text(mathOutput, fontSize = 13.sp, color = if (mathOk) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.error)
            }
        }
    }
    if (firstRun) {
        FirstRunDialog(
            draft = firstDraft,
            onDraft = { firstDraft = it },
            onFinish = { draft ->
                firstRun = false
                model.applyProfile(draft.profile, draft.selected)
            },
            // Back goes one step back; only on the first step does it skip the setup (B-7).
            onDismiss = { dismissLayer("first-run") },
        )
    }
    UpdateOfferDialog(model)
    if (syncOpen && sync.account == null) {
        SyncDialog(model) { syncOpen = false }
    }
    // Open until it worked: a name that is taken can be changed instead of typed again.
    if (createNote) NameDialog(if (createParent.isBlank()) "Neue Notiz" else "Notiz in diesem Ordner", "Vorlesung") { name ->
        fun done() { createNote = false; createParent = "" }
        if (name != null) model.createNote(name, createParent, ::done) else done()
    }
    if (createFolder) NameDialog(if (createParent.isBlank()) "Neuer Ordner" else "Unterordner", "Schule") { name ->
        fun done() { createFolder = false; createParent = "" }
        if (name != null) model.createFolder(name, createParent, ::done) else done()
    }
    movingMany?.let { paths ->
        val folders = remember(tree, paths) {
            ch.fasrv.fanotes.desk.bulkMoveTargets(collectFolders(tree), paths)
        }
        PromptCard(ch.fasrv.fanotes.desk.PROMPT_MOVE, onDismiss = { movingMany = null }, confirmLabel = null, onConfirm = {}) {
            Text(ui(ch.fasrv.fanotes.desk.treeSelectionCount(paths.size)), fontSize = 12.sp, color = LocalStatusInk.current.muted)
            if (paths.any { it.contains('/') }) {
                PromptChoice(ch.fasrv.fanotes.desk.PROMPT_ROOT) { model.moveEntries(paths, ""); movingMany = null }
            }
            folders.forEach { folder ->
                PromptChoice(folder, verbatim = true) { model.moveEntries(paths, folder); movingMany = null }
            }
            if (folders.isEmpty() && paths.none { it.contains('/') }) {
                Text(ui(ch.fasrv.fanotes.desk.PROMPT_NO_FOLDER), fontSize = 12.sp, color = LocalStatusInk.current.muted)
            }
        }
    }
    moving?.let { path ->
        val folders = remember(tree, path) {
            ch.fasrv.fanotes.desk.movableFolderTargets(collectFolders(tree), path)
        }
        val atRoot = !path.contains('/')
        PromptCard(ch.fasrv.fanotes.desk.PROMPT_MOVE, onDismiss = { moving = null }, confirmLabel = null, onConfirm = {}) {
            Text(path.substringAfterLast('/'), fontSize = 12.sp, color = LocalStatusInk.current.muted)
            if (!atRoot) {
                PromptChoice(ch.fasrv.fanotes.desk.PROMPT_ROOT) { model.moveEntry(path, ""); moving = null }
            }
            folders.forEach { folder ->
                PromptChoice(folder, verbatim = true) { model.moveEntry(path, folder); moving = null }
            }
            if (atRoot && folders.isEmpty()) {
                Text(ui(ch.fasrv.fanotes.desk.PROMPT_NO_FOLDER), fontSize = 12.sp, color = LocalStatusInk.current.muted)
            }
        }
    }
}

private fun dispatchCommandPlatform(
    context: android.content.Context,
    model: FaNotesViewModel,
    outcome: ch.fasrv.fanotes.desk.DeskWork,
    onImportPdf: () -> Unit,
    onImportSheet: () -> Unit,
    onExportPdf: () -> Unit,
    onDownload: () -> Unit,
    onReveal: () -> Unit,
) {
    when (outcome.platform) {
        "import-pdf" -> onImportPdf()
        "worksheet" -> onImportSheet()
        "reveal" -> onReveal()
        "export-pdf" -> onExportPdf()
        "download" -> onDownload()
        "share-latex" -> shareLatex(context, outcome.exports.lastOrNull())
        "clipboard" -> {
            val clipboard = context.getSystemService(ClipboardManager::class.java)
            clipboard?.setPrimaryClip(ClipData.newPlainText("FaNotes", outcome.clipboard))
        }
    }
    val export = model.pendingExport.value
    if (outcome.platform == "share-latex" && export != null) model.pendingExport.value = null
}

private fun shareLatex(context: android.content.Context, export: ch.fasrv.fanotes.desk.DeskExport?) {
    val body = export?.text ?: return
    val send = Intent(Intent.ACTION_SEND)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_SUBJECT, export.name)
        .putExtra(Intent.EXTRA_TEXT, body)
    runCatching { context.startActivity(Intent.createChooser(send, export.name)) }
}

internal fun openFollowedLink(
    context: android.content.Context,
    model: FaNotesViewModel,
    target: String,
    web: Boolean,
    anchor: String? = null,
) {
    if (!web) {
        model.openWikiTarget(target, anchor)
        return
    }
    val uri = android.net.Uri.parse(target.trim())
    // Notes come from sync and imports: only web and mail links open another app (not tel:, sms:, market:, intent:).
    if (uri.scheme?.lowercase() !in setOf("http", "https", "mailto")) {
        model.message.value = "Der Link konnte nicht geöffnet werden."
        return
    }
    val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, uri)
    runCatching { context.startActivity(intent) }.onFailure {
        model.message.value = "Der Link konnte nicht geöffnet werden."
    }
}

private fun allTreePaths(nodes: List<VaultNode>): Set<String> {
    val out = HashSet<String>()
    fun walk(list: List<VaultNode>) { for (n in list) { out += n.path; walk(n.children) } }
    walk(nodes)
    return out
}

private fun collectFolders(nodes: List<VaultNode>): List<String> {
    val found = mutableListOf<String>()
    fun walk(list: List<VaultNode>) {
        for (node in list) {
            if (node.kind != NoteKind.FOLDER) continue
            found += node.path
            walk(node.children)
        }
    }
    walk(nodes)
    return found
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun SidebarIconButton(label: String, onClick: () -> Unit, onLongClick: (() -> Unit)? = null, longClickLabel: String? = null, icon: @Composable () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val hovered by interaction.collectIsHoveredAsState()
    val pressed by interaction.collectIsPressedAsState()
    val hot = hovered || pressed
    Box(
        Modifier
            .size(LocalTouch.current.sidebarActionDp.dp)
            .hoverable(interaction)
            .combinedClickable(
                interactionSource = interaction,
                indication = null,
                onClickLabel = label,
                onLongClickLabel = longClickLabel?.let { ui(it) },
                onLongClick = onLongClick,
                onClick = onClick,
            ),
        contentAlignment = Alignment.Center,
    ) {
      Box(
        Modifier
            .size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_DP.dp)
            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_RADIUS_DP).dp))
            .background(if (hot) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent),
        contentAlignment = Alignment.Center,
      ) {
        androidx.compose.runtime.CompositionLocalProvider(
            androidx.compose.material3.LocalContentColor provides if (hot) MaterialTheme.colorScheme.onSurface else LocalStatusInk.current.muted,
        ) {
            icon()
        }
      }
    }
}

@Composable
private fun SidebarLabelButton(label: String, onClick: () -> Unit, wide: Boolean = false, description: String = label) {
    val interaction = remember { MutableInteractionSource() }
    val hovered by interaction.collectIsHoveredAsState()
    val pressed by interaction.collectIsPressedAsState()
    val hot = hovered || pressed
    Box(
        Modifier
            .height(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_DP.dp)
            .then(
                if (wide) Modifier.widthIn(min = ch.fasrv.fanotes.desk.SIDEBAR_PDF_MIN_DP.dp)
                else Modifier
            )
            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_RADIUS_DP).dp))
            .background(if (hot) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent)
            .hoverable(interaction)
            .clickable(interactionSource = interaction, indication = null, onClickLabel = ui(description), onClick = onClick)
            .padding(horizontal = ch.fasrv.fanotes.desk.SIDEBAR_PDF_PAD_DP.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            ui(label),
            fontSize = 12.sp,
            fontWeight = if (wide) FontWeight.ExtraBold else FontWeight.Medium,
            letterSpacing = if (wide) ch.fasrv.fanotes.desk.SIDEBAR_PDF_TRACKING.em else 0.em,
            color = if (hot) MaterialTheme.colorScheme.onSurface else LocalStatusInk.current.muted,
            maxLines = 1,
        )
    }
}

@Composable
private fun SidebarSearchField(query: String, onQuery: (String) -> Unit, onFocus: () -> Unit, panelOpen: Boolean) {
    // Once the results panel is closed the field must not keep the cursor or the soft keyboard.
    val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    androidx.compose.runtime.LaunchedEffect(panelOpen) {
        if (!panelOpen) {
            focusManager.clearFocus()
            keyboard?.hide()
        }
    }
    val interaction = remember { MutableInteractionSource() }
    val hovered by interaction.collectIsHoveredAsState()
    var focused by remember { mutableStateOf(false) }
    val hot = hovered || focused
    val ink = LocalStatusInk.current
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_MARGIN_X_DP.dp)
            .padding(bottom = ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_MARGIN_BOTTOM_DP.dp)
            .height(ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_DP.dp)
            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_RADIUS_DP).dp))
            .background(if (hot) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent)
            .hoverable(interaction)
            .padding(horizontal = ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_PAD_DP.dp)
            .semantics { contentDescription = ui("Notizen suchen") },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_GAP_DP.dp),
    ) {
        Icon(
            Icons.Filled.Search,
            contentDescription = null,
            modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_ICON_DP.dp),
            tint = ink.muted,
        )
        BasicTextField(
            value = query,
            onValueChange = {
                onQuery(it)
                onFocus()
            },
            modifier = Modifier.weight(1f).onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocus()
            },
            singleLine = true,
            textStyle = TextStyle(
                color = MaterialTheme.colorScheme.onSurface,
                fontSize = ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_SP.sp,
            ),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            decorationBox = { inner ->
                Box {
                    if (query.isEmpty()) {
                        Text(ui("Suchen …"), fontSize = ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_SP.sp, color = ink.muted)
                    }
                    inner()
                }
            },
        )
        if (query.isNotEmpty()) {
            val clearInteraction = remember { MutableInteractionSource() }
            val clearHot by clearInteraction.collectIsHoveredAsState()
            Box(
                Modifier
                    .size(ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_CLEAR_DP.dp)
                    .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_CLEAR_RADIUS_DP).dp))
                    .background(if (clearHot) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent)
                    .hoverable(clearInteraction)
                    .clickable(interactionSource = clearInteraction, indication = null, onClickLabel = ui("Suche leeren")) { onQuery("") },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Filled.Close,
                    contentDescription = ui("Suche leeren"),
                    modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_CLEAR_ICON_DP.dp),
                    tint = if (clearHot) MaterialTheme.colorScheme.onSurface else ink.muted,
                )
            }
        }
    }
}

@Composable
private fun TagFilterChip(label: String, active: Boolean, onClick: () -> Unit) {
    val borderAlpha = if (active) {
        ch.fasrv.fanotes.desk.TAG_FILTER_ACTIVE_BORDER_ALPHA
    } else {
        ch.fasrv.fanotes.desk.TAG_FILTER_BORDER_ALPHA
    }
    Text(
        ui(label),
        fontSize = 12.sp,
        color = if (active) MaterialTheme.colorScheme.onSurface else LocalStatusInk.current.muted,
        modifier = Modifier
            .height(ch.fasrv.fanotes.desk.TAG_FILTER_HEIGHT_DP.dp)
            .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = borderAlpha), RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(99).dp))
            .background(if (active) LocalStatusInk.current.panelActive else MaterialTheme.colorScheme.surface, RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(99).dp))
            .clickable(onClick = onClick)
            .padding(horizontal = ch.fasrv.fanotes.desk.TAG_FILTER_PAD_H_DP.dp)
            .wrapContentHeight(Alignment.CenterVertically),
    )
}

/** Tree entries (and their folders) that arrived from outside and were not opened yet. */
/** Multi-select state of the note list: the picked paths and how a row changes it. */
private class TreeSelect(
    val picked: Set<String>,
    val toggle: (String) -> Unit,
    val range: (String) -> Unit,
    val start: (String) -> Unit,
)

private val LocalTreeSelect = androidx.compose.runtime.staticCompositionLocalOf { TreeSelect(emptySet(), {}, {}, {}) }

private val LocalNewPaths = androidx.compose.runtime.staticCompositionLocalOf<Set<String>> { emptySet() }

@Composable
private fun VaultPane(
    modifier: Modifier,
    tree: List<VaultNode>,
    tags: List<String> = emptyList(),
    tagFilter: String? = null,
    onToggleTag: (String) -> Unit = {},
    searchQuery: String = "",
    onSearchQuery: (String) -> Unit = {},
    onOpenSearch: () -> Unit = {},
    searchOpen: Boolean = false,
    selected: String?,
    splitPath: String? = null,
    vaultLabel: String,
    syncLabel: String,
    onOpen: (String) -> Unit,
    onSync: () -> Unit,
    onCreateNote: () -> Unit,
    onQuickNote: () -> Unit = {},
    onCreateFolder: () -> Unit,
    onImportPdf: () -> Unit,
    onImportImage: () -> Unit,
    onImportSheet: () -> Unit,
    onOpenVault: () -> Unit,
    onPrivateVault: () -> Unit,
    onDelete: (String, Boolean, String) -> Unit,
    onDuplicate: (String) -> Unit = {},
    onRename: (String, String) -> Unit,
    renamingPath: String? = null,
    onCommitRename: (String, String) -> Unit = { _, _ -> },
    onCancelRename: () -> Unit = {},
    onMove: (String) -> Unit,
    onOpenTrash: () -> Unit,
    onMoveMany: (List<String>) -> Unit = {},
    onDeleteMany: (List<String>) -> Unit = {},
    onDrop: (String, Boolean, String) -> Unit,
    localFolders: List<String> = emptyList(),
    onToggleLocal: (String) -> Unit = {},
    colors: Map<String, String>,
    onFolderColor: (String, String?) -> Unit,
    expanded: Set<String>,
    onToggleFolder: (String) -> Unit,
    onToggleFolders: () -> Unit = {},
    onCopyWiki: (String) -> Unit = {},
    onSetFolderExpanded: (String, Boolean) -> Unit = { _, _ -> },
    onOpenSplit: (String) -> Unit,
    onCreateNoteIn: (String) -> Unit = {},
    onCreateFolderIn: (String) -> Unit = {},
    bookFolders: Set<String> = emptySet(),
    onImportPdfIn: (String) -> Unit = {},
    onImportBook: (String) -> Unit = {},
    onDetachBook: (String) -> Unit = {},
    conflicts: List<ch.fasrv.fanotes.sync.SyncConflict>,
    onResolve: (ch.fasrv.fanotes.sync.SyncConflict, String) -> Unit,
    compact: Boolean = false,
    rowHeightDp: Int? = null,
    radiusDp: Int = 10,
    onCollapse: () -> Unit = {},
    treeSort: String = "name",
    onToggleTreeSort: () -> Unit = {},
) {
    Column(modifier.background(MaterialTheme.colorScheme.surface)) {
        Row(
            Modifier
                .fillMaxWidth()
                .padding(
                    start = ch.fasrv.fanotes.desk.SIDEBAR_HEADER_PAD_X_DP.dp,
                    end = ch.fasrv.fanotes.desk.SIDEBAR_HEADER_PAD_X_DP.dp,
                    top = ch.fasrv.fanotes.desk.SIDEBAR_HEADER_PAD_TOP_DP.dp,
                    bottom = ch.fasrv.fanotes.desk.SIDEBAR_HEADER_PAD_BOTTOM_DP.dp,
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SIDEBAR_HEADER_GAP_DP.dp),
        ) {
            Text(
                if (vaultLabel == "Auf diesem Tablet") ui(vaultLabel) else vaultLabel,
                modifier = Modifier
                    .weight(1f)
                    .padding(
                        horizontal = ch.fasrv.fanotes.desk.SIDEBAR_VAULT_PAD_X_DP.dp,
                        vertical = ch.fasrv.fanotes.desk.SIDEBAR_VAULT_PAD_Y_DP.dp,
                    ),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                fontSize = ch.fasrv.fanotes.desk.SIDEBAR_VAULT_SP.sp,
                fontWeight = FontWeight(ch.fasrv.fanotes.desk.SIDEBAR_VAULT_WEIGHT),
                letterSpacing = ch.fasrv.fanotes.desk.SIDEBAR_VAULT_TRACKING.em,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_GAP_DP.dp)) {
                val byRecency = treeSort == ch.fasrv.fanotes.vault.TREE_SORT_MODIFIED
                SidebarIconButton(
                    ui(if (byRecency) "Sortierung: zuletzt geändert zuerst. Klicken für Name (A–Z)." else "Sortierung: Name (A–Z). Klicken für zuletzt geändert zuerst."),
                    onToggleTreeSort,
                ) {
                    Icon(
                        if (byRecency) Icons.Filled.Schedule else Icons.Filled.SortByAlpha,
                        contentDescription = null,
                        modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_ICON_DP.dp),
                    )
                }
                SidebarIconButton("Seitenleiste einklappen", onCollapse) {
                    Icon(Icons.Filled.Menu, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_ICON_DP.dp))
                }
            }
        }
        // The vault title keeps the whole row; the creation actions sit on their own line so the name is not truncated.
        Row(
            Modifier
                .padding(horizontal = ch.fasrv.fanotes.desk.SIDEBAR_HEADER_PAD_X_DP.dp)
                .padding(bottom = ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_MARGIN_BOTTOM_DP.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_GAP_DP.dp),
        ) {
            SidebarIconButton("Neue Notiz", onCreateNote, onLongClick = onQuickNote, longClickLabel = "Schnellnotiz ohne Namen") {
                Icon(Icons.AutoMirrored.Filled.NoteAdd, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_ICON_DP.dp))
            }
            SidebarIconButton("Neuer Ordner", onCreateFolder) {
                Icon(Icons.Filled.CreateNewFolder, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_ICON_DP.dp))
            }
            SidebarLabelButton("PDF", onImportPdf, wide = true)
        }
        SidebarSearchField(searchQuery, onSearchQuery, onOpenSearch, searchOpen)
        Row(
            Modifier
                .padding(horizontal = ch.fasrv.fanotes.desk.SIDEBAR_HEADER_PAD_X_DP.dp)
                .padding(bottom = ch.fasrv.fanotes.desk.SIDEBAR_SEARCH_MARGIN_BOTTOM_DP.dp),
            horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_GAP_DP.dp),
        ) {
            SidebarLabelButton("Sync", onSync, description = syncLabel.ifBlank { "Sync" })
            SidebarLabelButton("Bild", onImportImage)
            SidebarLabelButton("Blatt", onImportSheet)
            SidebarLabelButton(
                if (expanded.isEmpty()) "Aufklappen" else "Zuklappen",
                onToggleFolders,
                description = if (expanded.isEmpty()) "Alle Ordner aufklappen" else "Alle Ordner zuklappen",
            )
        }
        if (conflicts.isNotEmpty()) {
            Text(ui("Konflikte"), fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 12.dp, top = 8.dp, end = 12.dp))
            conflicts.forEach { conflict ->
                Column(Modifier.padding(vertical = 4.dp)) {
                    Text(conflict.path.substringAfterLast('/'), maxLines = 1, fontSize = 13.sp)
                    Row {
                        TextButton(onClick = { onResolve(conflict, "remote") }) { Text(ui("Server")) }
                        TextButton(onClick = { onResolve(conflict, "local") }) { Text(ui("Tablet")) }
                        if (ch.fasrv.fanotes.desk.isMarkdownConflictPath(conflict.path)) {
                            TextButton(onClick = { onResolve(conflict, "both") }) { Text(ui("Beide")) }
                        }
                    }
                }
            }
        }
        if (tags.isNotEmpty()) {
            FlowRow(
                Modifier
                    .fillMaxWidth()
                    .padding(
                        start = ch.fasrv.fanotes.desk.TAG_FILTER_PAD_X_DP.dp,
                        end = ch.fasrv.fanotes.desk.TAG_FILTER_PAD_X_DP.dp,
                        top = ch.fasrv.fanotes.desk.TAG_FILTER_PAD_TOP_DP.dp,
                    ),
                horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.TAG_FILTER_GAP_DP.dp),
                verticalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.TAG_FILTER_GAP_DP.dp),
            ) {
                tags.forEach { tag ->
                    TagFilterChip("#$tag", tag == tagFilter) { onToggleTag(tag) }
                }
                if (tagFilter != null) {
                    TagFilterChip("Filter aus", false) { onToggleTag(tagFilter) }
                }
            }
        }
        var treeFocus by remember(selected) { mutableStateOf(selected) }
        val treeFocusRequester = remember { FocusRequester() }
        var picked by remember { mutableStateOf<Set<String>>(emptySet()) }
        var pickAnchor by remember { mutableStateOf<String?>(null) }
        // Rows that vanish (moved, deleted, synced away) leave the selection.
        androidx.compose.runtime.LaunchedEffect(tree) {
            if (picked.isNotEmpty()) {
                val next = ch.fasrv.fanotes.desk.pruneTreeSelection(picked, allTreePaths(tree))
                if (next != picked) picked = next
            }
        }
        val treeSelect = remember(picked, tree, expanded) {
            TreeSelect(
                picked = picked,
                toggle = { path ->
                    picked = ch.fasrv.fanotes.desk.toggleTreeSelection(picked, path)
                    pickAnchor = path
                },
                range = { path ->
                    picked = ch.fasrv.fanotes.desk.rangeTreeSelection(
                        ch.fasrv.fanotes.desk.visibleTreePaths(tree.map { it.toTreeKey() }, expanded), picked, pickAnchor, path,
                    )
                },
                start = { path ->
                    picked = picked + path
                    pickAnchor = path
                },
            )
        }
        if (picked.isNotEmpty()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(ch.fasrv.fanotes.desk.TREE_SELECT_BAR_DP.dp)
                    .background(LocalStatusInk.current.panelActive)
                    .padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SidebarIconButton(ch.fasrv.fanotes.desk.TREE_SELECT_CLEAR, { picked = emptySet() }) {
                    Icon(Icons.Filled.Close, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_ICON_DP.dp))
                }
                Text(
                    ui(ch.fasrv.fanotes.desk.treeSelectionCount(picked.size)),
                    modifier = Modifier.weight(1f).padding(horizontal = 4.dp),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                )
                SidebarIconButton(ch.fasrv.fanotes.desk.TREE_SELECT_MOVE, { onMoveMany(ch.fasrv.fanotes.desk.treeSelectionRoots(picked)) }) {
                    Icon(Icons.AutoMirrored.Filled.DriveFileMove, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_ICON_DP.dp))
                }
                SidebarIconButton(ch.fasrv.fanotes.desk.TREE_SELECT_DELETE, { onDeleteMany(ch.fasrv.fanotes.desk.treeSelectionRoots(picked)) }) {
                    Icon(Icons.Filled.Delete, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_ICON_DP.dp))
                }
            }
        }
        var dragPath by remember { mutableStateOf<String?>(null) }
        var dragFolder by remember { mutableStateOf(false) }
        var dropDest by remember { mutableStateOf<String?>(null) }
        val rowBounds = remember { androidx.compose.runtime.mutableStateMapOf<String, TreeRowBox>() }
        var listBounds by remember { mutableStateOf<TreeBox?>(null) }
        if (tree.isEmpty()) {
            Column(
                Modifier.weight(1f).fillMaxWidth().padding(top = 28.dp, start = ch.fasrv.fanotes.desk.TREE_WRAP_PAD_X_DP.dp, end = ch.fasrv.fanotes.desk.TREE_WRAP_PAD_X_DP.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Text(
                    ui(ch.fasrv.fanotes.desk.EMPTY_VAULT_MESSAGE),
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                )
                TextButton(onClick = onCreateNote) { Text(ui(ch.fasrv.fanotes.desk.EMPTY_VAULT_ACTION)) }
            }
        } else LazyColumn(
            Modifier
                .weight(1f)
                .padding(
                    start = ch.fasrv.fanotes.desk.TREE_WRAP_PAD_X_DP.dp,
                    end = ch.fasrv.fanotes.desk.TREE_WRAP_PAD_X_DP.dp,
                    top = ch.fasrv.fanotes.desk.TREE_WRAP_PAD_TOP_DP.dp,
                    bottom = ch.fasrv.fanotes.desk.TREE_WRAP_PAD_BOTTOM_DP.dp,
                )
                .focusRequester(treeFocusRequester)
                .focusable()
                .onPreviewKeyEvent { event ->
                    if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                    // The name field sits inside the list: while it is open, Delete, Enter, Home and the arrows are its own.
                    if (renamingPath != null) return@onPreviewKeyEvent false
                    if (picked.isNotEmpty() && event.key == Key.Escape) {
                        picked = emptySet()
                        return@onPreviewKeyEvent true
                    }
                    if (picked.isNotEmpty() && event.key == Key.Delete) {
                        onDeleteMany(ch.fasrv.fanotes.desk.treeSelectionRoots(picked))
                        return@onPreviewKeyEvent true
                    }
                    if (event.key == Key.Spacebar && treeFocus != null) {
                        treeSelect.toggle(treeFocus!!)
                        return@onPreviewKeyEvent true
                    }
                    if (!event.isCtrlPressed && !event.isAltPressed && !event.isMetaPressed && Character.isLetterOrDigit(event.utf16CodePoint)) {
                        // Type-ahead: a letter jumps to the next visible row that starts with it.
                        val hit = ch.fasrv.fanotes.desk.treeTypeAhead(tree.map { it.toTreeKey() }, expanded, treeFocus, event.utf16CodePoint.toChar())
                        if (hit != null) treeFocus = hit
                        return@onPreviewKeyEvent hit != null
                    }
                    val command = when (event.key) {
                        Key.DirectionDown -> "down"
                        Key.DirectionUp -> "up"
                        Key.MoveHome -> "home"
                        Key.MoveEnd -> "end"
                        Key.DirectionLeft -> "left"
                        Key.DirectionRight -> "right"
                        Key.F2 -> "rename"
                        Key.Delete -> "delete"
                        Key.Enter, Key.NumPadEnter -> if (event.isShiftPressed) "split" else "open"
                        else -> return@onPreviewKeyEvent false
                    }
                    val step = ch.fasrv.fanotes.desk.applyTreeKey(tree.map { it.toTreeKey() }, expanded, treeFocus, command)
                    treeFocus = step.focus
                    (step.expanded - expanded).forEach { onSetFolderExpanded(it, true) }
                    (expanded - step.expanded).forEach { onSetFolderExpanded(it, false) }
                    val focused = step.focus?.let { path -> findVaultNode(tree, path) }
                    when (step.action) {
                        ch.fasrv.fanotes.desk.TreeKeyAction.OPEN -> step.focus?.let(onOpen)
                        ch.fasrv.fanotes.desk.TreeKeyAction.OPEN_SPLIT -> step.focus?.let(onOpenSplit)
                        ch.fasrv.fanotes.desk.TreeKeyAction.RENAME -> focused?.let { onRename(it.path, it.name) }
                        ch.fasrv.fanotes.desk.TreeKeyAction.DELETE -> focused?.let { onDelete(it.path, it.kind == NoteKind.FOLDER, it.name) }
                        null -> Unit
                    }
                    true
                }
                .onGloballyPositioned {
                    val bounds = it.boundsInRoot()
                    listBounds = TreeBox(bounds.left, bounds.top, bounds.right, bounds.bottom)
                }
                .background(if (dropDest == "") MaterialTheme.colorScheme.primary.copy(alpha = 0.08f) else Color.Transparent),
            userScrollEnabled = dragPath == null,
            contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 12.dp),
        ) {
            items(tree, key = { it.path }) { node ->
              CompositionLocalProvider(LocalTreeSelect provides treeSelect) {
                NoteRow(
                    node, selected, splitPath, treeFocus, colors, expanded, onOpen, onDelete, onDuplicate, onCopyWiki, onRename, renamingPath, onCommitRename, onCancelRename, onMove, onFolderColor, onToggleFolder, onOpenSplit,
                    onCreateNoteIn, onCreateFolderIn, bookFolders, onImportPdfIn, onImportBook, onDetachBook,
                    {
                        treeFocus = it
                        runCatching { treeFocusRequester.requestFocus() }
                    },
                    localFolders, onToggleLocal, compact, rowHeightDp, radiusDp,
                    dragPath = dragPath,
                    dropDest = dropDest,
                    onRowBounds = { path, box -> if (box == null) rowBounds.remove(path) else rowBounds[path] = box },
                    onEmptyBounds = { path, box ->
                        val key = "\u0000empty:$path"
                        if (box == null) rowBounds.remove(key) else rowBounds[key] = box
                    },
                    onDragStart = { path, folder ->
                        dragPath = path
                        dragFolder = folder
                        dropDest = null
                    },
                    onDrag = { path, folder, x, y ->
                        dropDest = resolveTreeDrop(path, folder, rowBounds.values.toList(), x, y, listBounds)
                    },
                    onDragEnd = {
                        val path = dragPath
                        val folder = dragFolder
                        val dest = dropDest
                        dragPath = null
                        dropDest = null
                        if (path != null && dest != null) onDrop(path, folder, dest)
                    },
                    onDragCancel = {
                        dragPath = null
                        dropDest = null
                    },
                    depth = 0,
                )
              }
            }
        }
        Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = ch.fasrv.fanotes.desk.TREE_WRAP_PAD_X_DP.dp)
                .clip(RoundedCornerShape(radiusDp.dp))
                .clickable(onClick = onOpenTrash)
                .heightIn(min = 40.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(androidx.compose.material.icons.Icons.Outlined.Delete, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.SIDEBAR_ACTION_ICON_DP.dp), tint = LocalStatusInk.current.muted)
            Text(ui("Papierkorb"), fontSize = 13.sp, color = LocalStatusInk.current.soft)
        }
        // Over the soft keyboard these two buttons would take the room of the row that is being renamed.
        val keyboardUp = WindowInsets.ime.getBottom(LocalDensity.current) > 0
        if (renamingPath == null || !keyboardUp) FlowRow(
            Modifier.fillMaxWidth().padding(horizontal = ch.fasrv.fanotes.desk.SIDEBAR_HEADER_PAD_X_DP.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            listOf("Vault-Ordner öffnen" to onOpenVault, "Tablet-Vault verwenden" to onPrivateVault).forEach { (label, action) ->
                androidx.compose.material3.OutlinedButton(
                    onClick = action,
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                    modifier = Modifier.heightIn(min = 36.dp),
                ) { Text(ui(label), fontSize = 12.sp, maxLines = 1) }
            }
        }
        Box(
            Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)),
        )
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = ch.fasrv.fanotes.desk.SIDEBAR_FOOTER_DP.dp)
                .padding(
                    horizontal = ch.fasrv.fanotes.desk.SIDEBAR_FOOTER_PAD_X_DP.dp,
                    vertical = ch.fasrv.fanotes.desk.SIDEBAR_FOOTER_PAD_Y_DP.dp,
                ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                ch.fasrv.fanotes.desk.sidebarFileLabel(ch.fasrv.fanotes.desk.sidebarFileCount(tree), ch.fasrv.fanotes.desk.ChromeText.language),
                fontSize = 12.sp,
                color = LocalStatusInk.current.muted,
            )
        }
    }
}

@Composable
private fun TreeMenuLabel(label: String) {
    Text(
        upperUi(label),
        fontSize = 12.sp,
        fontWeight = FontWeight.ExtraBold,
        letterSpacing = 0.09.em,
        color = LocalStatusInk.current.muted,
        modifier = Modifier.padding(start = 8.dp, top = 5.dp, end = 8.dp, bottom = 3.dp),
    )
}

@Composable
private fun treeMenuImage(id: String) = when (id) {
    "plus" -> Icons.Filled.Add
    "file" -> Icons.AutoMirrored.Filled.InsertDriveFile
    "file-text" -> Icons.Filled.Description
    "close" -> Icons.Filled.Close
    "folder-plus" -> Icons.Filled.CreateNewFolder
    "columns" -> Icons.Filled.ViewColumn
    "pencil" -> Icons.Filled.Edit
    "move" -> Icons.AutoMirrored.Filled.DriveFileMove
    "copy" -> Icons.Filled.FileCopy
    "trash" -> Icons.Filled.Delete
    else -> Icons.Filled.Folder
}

@Composable
private fun TreeMenuItem(label: String, danger: Boolean = false, onClick: () -> Unit) {
    val accent = Color(ch.fasrv.fanotes.desk.noteTabAccentArgb(MaterialTheme.colorScheme.background.luminance() < 0.5f))
    val tint = if (danger) MaterialTheme.colorScheme.error else accent
    Row(
        Modifier
            .fillMaxWidth()
            .height(LocalTouch.current.menuRowDp.dp)
            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.TREE_MENU_ROW_RADIUS_DP).dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.TREE_MENU_ICON_GAP_DP.dp),
    ) {
        Icon(
            treeMenuImage(ch.fasrv.fanotes.desk.treeMenuIcon(label)),
            contentDescription = null,
            modifier = Modifier.size(ch.fasrv.fanotes.desk.TREE_MENU_ICON_DP.dp),
            tint = tint,
        )
        Text(
            ui(label),
            fontSize = 12.sp,
            color = if (danger) MaterialTheme.colorScheme.error else LocalStatusInk.current.soft,
        )
    }
}

@Composable
private fun NoteRow(
    node: VaultNode,
    selected: String?,
    splitPath: String?,
    treeFocus: String?,
    colors: Map<String, String>,
    expanded: Set<String>,
    onOpen: (String) -> Unit,
    onDelete: (String, Boolean, String) -> Unit,
    onDuplicate: (String) -> Unit = {},
    onCopyWiki: (String) -> Unit = {},
    onRename: (String, String) -> Unit,
    renamingPath: String? = null,
    onCommitRename: (String, String) -> Unit = { _, _ -> },
    onCancelRename: () -> Unit = {},
    onMove: (String) -> Unit,
    onFolderColor: (String, String?) -> Unit,
    onToggleFolder: (String) -> Unit,
    onOpenSplit: (String) -> Unit,
    onCreateNoteIn: (String) -> Unit,
    onCreateFolderIn: (String) -> Unit,
    bookFolders: Set<String>,
    onImportPdfIn: (String) -> Unit,
    onImportBook: (String) -> Unit,
    onDetachBook: (String) -> Unit,
    onTreeFocus: (String) -> Unit,
    localFolders: List<String>,
    onToggleLocal: (String) -> Unit,
    compact: Boolean,
    rowHeightDp: Int?,
    radiusDp: Int,
    dragPath: String?,
    dropDest: String?,
    onRowBounds: (String, TreeRowBox?) -> Unit,
    onEmptyBounds: (String, TreeRowBox?) -> Unit,
    onDragStart: (String, Boolean) -> Unit,
    onDrag: (String, Boolean, Float, Float) -> Unit,
    onDragEnd: () -> Unit,
    onDragCancel: () -> Unit,
    depth: Int,
) {
    val folderColor = colors[node.path]
    val folder = node.kind == NoteKind.FOLDER
    val openFolder = folder && node.path in expanded
    // A row that leaves the tree (collapsed folder, deleted note) must not keep an old position for drops.
    androidx.compose.runtime.DisposableEffect(node.path) { onDispose { onRowBounds(node.path, null) } }
    val dragging = dragPath == node.path
    val dropHere = !dropDest.isNullOrEmpty() && folder && node.path == dropDest
    val handleOrigin = remember { floatArrayOf(0f, 0f) }
    val treeShape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.TREE_ROW_RADIUS_DP).dp)
    val inSplit = splitPath != null && node.path == splitPath && node.path != selected
    val rowInteraction = remember(node.path) { MutableInteractionSource() }
    val rowHovered by rowInteraction.collectIsHoveredAsState()
    val actionsOpen = ch.fasrv.fanotes.desk.treeRowShowsActions(rowHovered, node.path == treeFocus)
    val accentHex = "#%06x".format(MaterialTheme.colorScheme.primary.toArgb() and 0xFFFFFF)
    val textHex = "#%06x".format(MaterialTheme.colorScheme.onSurface.toArgb() and 0xFFFFFF)
    var menu by remember(node.path) { mutableStateOf(false) }
    val haptic = androidx.compose.ui.platform.LocalHapticFeedback.current
    val treeSelect = LocalTreeSelect.current
    val isPicked = node.path in treeSelect.picked
    val selecting = treeSelect.picked.isNotEmpty()
    Row(
        Modifier
            .fillMaxWidth()
            .padding(start = (depth * ch.fasrv.fanotes.desk.TREE_DEPTH_DP).dp)
            .height(LocalTouch.current.treeRowHeightDp(ch.fasrv.fanotes.desk.chromeRowHeightDp(compact, rowHeightDp)).dp)
            .alpha(if (dragging) ch.fasrv.fanotes.desk.TREE_DRAG_ALPHA else 1f)
            .hoverable(rowInteraction)
            // A 0 dp border still draws a hairline in Compose: only add the ring when it is shown.
            .then(
                if (dropHere || node.path == treeFocus) {
                    Modifier.border(
                        1.dp,
                        if (dropHere) MaterialTheme.colorScheme.primary.copy(alpha = ch.fasrv.fanotes.desk.TREE_DROP_BORDER_ALPHA)
                        else MaterialTheme.colorScheme.primary,
                        treeShape,
                    )
                } else {
                    Modifier
                },
            )
            .clip(treeShape)
            .then(
                when {
                    dropHere -> Modifier.background(
                        MaterialTheme.colorScheme.primary.copy(alpha = ch.fasrv.fanotes.desk.TREE_DROP_ALPHA),
                    )
                    isPicked -> Modifier.background(MaterialTheme.colorScheme.primary.copy(alpha = 0.16f))
                    node.path == selected -> Modifier.background(LocalStatusInk.current.panelActive)
                    rowHovered -> Modifier.background(
                        MaterialTheme.colorScheme.surfaceVariant.copy(alpha = ch.fasrv.fanotes.desk.treeHoverAlpha(folder)),
                    )
                    else -> Modifier
                },
            )
            .onGloballyPositioned {
                val bounds = it.boundsInRoot()
                onRowBounds(node.path, TreeRowBox(node.path, folder, TreeBox(bounds.left, bounds.top, bounds.right, bounds.bottom)))
            }
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (selecting) {
            Icon(
                if (isPicked) Icons.Filled.CheckCircle else Icons.Filled.RadioButtonUnchecked,
                contentDescription = ui(if (isPicked) "Ausgewählt" else "Nicht ausgewählt"),
                tint = if (isPicked) MaterialTheme.colorScheme.primary else LocalStatusInk.current.muted,
                modifier = Modifier.padding(end = 6.dp).size(18.dp).clickable { treeSelect.toggle(node.path) },
            )
        }
        if (node.path != selected && node.path in LocalNewPaths.current) {
            Box(
                Modifier
                    .padding(end = 4.dp)
                    .size(7.dp)
                    .clip(androidx.compose.foundation.shape.CircleShape)
                    .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.85f)),
            )
        }
        if (ch.fasrv.fanotes.desk.treeRowShowsMark() && (node.path == selected || inSplit)) {
            Box(
                Modifier
                    .padding(end = 4.dp)
                    .width(ch.fasrv.fanotes.desk.TREE_MARK_WIDTH_DP.dp)
                    .height(ch.fasrv.fanotes.desk.TREE_MARK_HEIGHT_DP.dp)
                    .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(2).dp))
                    .background(
                        if (node.path == selected) MaterialTheme.colorScheme.primary
                        else MaterialTheme.colorScheme.primary.copy(alpha = ch.fasrv.fanotes.desk.TREE_SPLIT_MARK_ALPHA),
                    ),
            )
        }
        Text(
            ui(if (!folder) "" else if (openFolder) "▾" else "▸"),
            fontSize = 12.sp,
            color = LocalStatusInk.current.muted,
            modifier = Modifier.width(ch.fasrv.fanotes.desk.TREE_CHEVRON_DP.dp).clickable {
                onTreeFocus(node.path)
                if (selecting && !folder) treeSelect.toggle(node.path)
                else if (folder) onToggleFolder(node.path) else onOpen(node.path)
            },
        )
        if (folder) {
            Icon(
                Icons.Filled.Folder,
                contentDescription = null,
                tint = Color(
                    android.graphics.Color.parseColor(
                        ch.fasrv.fanotes.desk.folderIconInk(folderColor, accentHex, textHex),
                    ),
                ),
                modifier = Modifier.size(ch.fasrv.fanotes.desk.TREE_ICON_DP.dp),
            )
        } else {
            Icon(
                when (node.kind) {
                    NoteKind.PDF -> Icons.Filled.PictureAsPdf
                    NoteKind.STORY -> Icons.AutoMirrored.Filled.MenuBook
                    else -> Icons.Filled.Description
                },
                contentDescription = null,
                tint = LocalStatusInk.current.muted,
                modifier = Modifier.size(ch.fasrv.fanotes.desk.TREE_ICON_DP.dp),
            )
        }
        val nameInk = when {
            folder -> Color(
                android.graphics.Color.parseColor(
                    ch.fasrv.fanotes.desk.folderNameInk(
                        folderColor,
                        "#%06x".format(MaterialTheme.colorScheme.primary.toArgb() and 0xFFFFFF),
                        "#%06x".format(MaterialTheme.colorScheme.onSurface.toArgb() and 0xFFFFFF),
                    ),
                ),
            )
            ch.fasrv.fanotes.desk.rowIsSplitCompanion(node.path, selected, splitPath) ->
                LocalStatusInk.current.soft
            else -> MaterialTheme.colorScheme.onSurface
        }
        if (renamingPath == node.path) {
            // The whole name is selected (it is shown without its extension), so typing replaces it.
            var draft by remember(node.path, node.name) {
                mutableStateOf(androidx.compose.ui.text.input.TextFieldValue(node.name, androidx.compose.ui.text.TextRange(0, node.name.length)))
            }
            // Set once the field is done (saved or cancelled), so the focus it then loses does not save again.
            val closed = remember(node.path) { booleanArrayOf(false) }
            // A new field reports "not focused" before it gets the focus: only losing a focus it had ends the renaming.
            val focused = remember(node.path) { booleanArrayOf(false) }
            val renameFocus = remember(node.path) { FocusRequester() }
            val window = androidx.compose.ui.platform.LocalWindowInfo.current
            val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
            fun finish() {
                if (closed[0]) return
                closed[0] = true
                val next = ch.fasrv.fanotes.desk.treeRenameCommit(node.name, draft.text)
                if (next == null) onCancelRename() else onCommitRename(node.path, next)
            }
            LaunchedEffect(node.path) {
                // The field takes the keys at once, or the first letters typed would be lost. The row's menu is a window of
                // its own: the on-screen keyboard only comes once this window has the focus back.
                runCatching { renameFocus.requestFocus() }
                if (window.isWindowFocused) return@LaunchedEffect
                withTimeoutOrNull(2_000) { androidx.compose.runtime.snapshotFlow { window.isWindowFocused }.first { it } }
                if (!focused[0]) runCatching { renameFocus.requestFocus() }
                keyboard?.show()
            }
            BasicTextField(
                value = draft,
                onValueChange = { draft = it },
                singleLine = true,
                textStyle = TextStyle(color = MaterialTheme.colorScheme.onSurface, fontSize = ch.fasrv.fanotes.desk.TREE_RENAME_SP.sp),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { finish() }),
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 8.dp)
                    .height(ch.fasrv.fanotes.desk.TREE_RENAME_DP.dp)
                    .focusRequester(renameFocus)
                    .onFocusChanged {
                        if (it.isFocused) focused[0] = true else if (focused[0]) finish()
                    }
                    .onPreviewKeyEvent { event ->
                        // Back as a key would first take the focus away, and that saves.
                        if (event.type == KeyEventType.KeyDown && (event.key == Key.Escape || event.key == Key.Back)) {
                            closed[0] = true
                            onCancelRename()
                            true
                        } else false
                    }
                    .border(2.dp, MaterialTheme.colorScheme.primary.copy(alpha = ch.fasrv.fanotes.desk.TREE_RENAME_RING), RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.TREE_RENAME_RADIUS_DP).dp))
                    .padding(1.dp)
                    .border(1.dp, MaterialTheme.colorScheme.primary, RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.TREE_RENAME_RADIUS_DP).dp))
                    .background(MaterialTheme.colorScheme.background)
                    .padding(horizontal = ch.fasrv.fanotes.desk.TREE_RENAME_PAD_DP.dp),
                decorationBox = { inner -> Box(contentAlignment = Alignment.CenterStart) { inner() } },
            )
            Icon(
                Icons.Filled.Check,
                contentDescription = ui("Namen übernehmen"),
                modifier = Modifier.size(ch.fasrv.fanotes.desk.TREE_RENAME_ACTION_DP.dp).clickable { finish() },
                tint = LocalStatusInk.current.muted,
            )
            Icon(
                Icons.Filled.Close,
                contentDescription = ui("Umbenennen abbrechen"),
                modifier = Modifier.size(ch.fasrv.fanotes.desk.TREE_RENAME_ACTION_DP.dp).clickable {
                    closed[0] = true
                    onCancelRename()
                },
                tint = LocalStatusInk.current.muted,
            )
        } else Text(
            node.name,
            maxLines = 1,
            fontSize = ch.fasrv.fanotes.desk.TREE_LABEL_SP.sp,
            fontWeight = if (folder) androidx.compose.ui.text.font.FontWeight(ch.fasrv.fanotes.desk.FOLDER_NAME_WEIGHT) else FontWeight.Normal,
            color = nameInk,
            modifier = Modifier
                .weight(1f)
                .padding(start = 8.dp)
                .onGloballyPositioned {
                    val bounds = it.boundsInRoot()
                    handleOrigin[0] = bounds.left
                    handleOrigin[1] = bounds.top
                }
                .pointerInput(node.path) {
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        val keys = currentEvent.keyboardModifiers
                        val ctrlTap = keys.isPointerCtrlPressed || keys.isPointerMetaPressed
                        val shiftTap = keys.isPointerShiftPressed
                        val slop = viewConfiguration.touchSlop
                        val held = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                            while (true) {
                                val event = awaitPointerEvent()
                                val change = event.changes.firstOrNull { it.id == down.id } ?: return@withTimeoutOrNull "cancel"
                                val dx = change.position.x - down.position.x
                                val dy = change.position.y - down.position.y
                                if (dx * dx + dy * dy > slop * slop) return@withTimeoutOrNull "scroll"
                                if (!change.pressed) return@withTimeoutOrNull "tap"
                            }
                            "tap"
                        }
                        when (held) {
                            "tap" -> {
                                onTreeFocus(node.path)
                                when {
                                    shiftTap -> treeSelect.range(node.path)
                                    ctrlTap || selecting -> treeSelect.toggle(node.path)
                                    folder -> onToggleFolder(node.path)
                                    else -> onOpen(node.path)
                                }
                            }
                            "scroll", "cancel" -> Unit
                            else -> {
                                onDragStart(node.path, folder)
                                haptic.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.LongPress)
                                var moved = false
                                var ended = false
                                while (true) {
                                    val event = awaitPointerEvent()
                                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                    change.consume()
                                    onDrag(node.path, folder, handleOrigin[0] + change.position.x, handleOrigin[1] + change.position.y)
                                    if (abs(change.position.x - down.position.x) > slop || abs(change.position.y - down.position.y) > slop) moved = true
                                    if (!change.pressed) {
                                        ended = true
                                        break
                                    }
                                }
                                if (ended && moved) onDragEnd() else onDragCancel()
                                // A long press released without dragging opens the row actions (touch has no hover).
                                if (ended && !moved) {
                                    onTreeFocus(node.path)
                                    menu = true
                                }
                            }
                        }
                    }
                },
        )
        if (ch.fasrv.fanotes.desk.treeFolderShowsDot(folder, actionsOpen)) {
            Box(
                Modifier
                    .padding(end = ch.fasrv.fanotes.desk.TREE_FOLDER_DOT_INSET_DP.dp)
                    .size(ch.fasrv.fanotes.desk.TREE_FOLDER_DOT_DP.dp)
                    .clip(CircleShape)
                    .background(
                        Color(
                            android.graphics.Color.parseColor(
                                ch.fasrv.fanotes.desk.folderDotInk(folderColor, accentHex),
                            ),
                        ).copy(alpha = ch.fasrv.fanotes.desk.TREE_FOLDER_DOT_ALPHA),
                    ),
            )
        }
        if (actionsOpen) {
            val local = pathIsSyncExcluded(node.path, localFolders)
            Box {
                Icon(
                    Icons.Filled.MoreVert,
                    contentDescription = ui("Aktionen für") + " ${node.name}",
                    tint = LocalStatusInk.current.muted,
                    modifier = Modifier.size(22.dp).clickable { menu = true },
                )
                DropdownMenu(
                    expanded = menu,
                    onDismissRequest = { menu = false },
                    // A closing menu gives the keys back at once: what is typed while it fades belongs to the name field.
                    properties = androidx.compose.ui.window.PopupProperties(focusable = menu),
                    modifier = Modifier.width(ch.fasrv.fanotes.desk.TREE_MENU_WIDTH_DP.dp),
                    shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.TREE_MENU_RADIUS_DP).dp),
                    containerColor = LocalStatusInk.current.panelStrong,
                    tonalElevation = 0.dp,
                    shadowElevation = 20.dp,
                    border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.PREVIEW_BORDER_STRONG_ALPHA)),
                ) {
                    Column(Modifier.padding(ch.fasrv.fanotes.desk.TREE_MENU_PAD_DP.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.TREE_MENU_HEAD_GAP_DP.dp),
                            modifier = Modifier.padding(start = 5.dp, end = 5.dp, top = 3.dp, bottom = 8.dp),
                        ) {
                            val headAccent = Color(ch.fasrv.fanotes.desk.noteTabAccentArgb(MaterialTheme.colorScheme.background.luminance() < 0.5f))
                            val headTint = folderColor?.let { runCatching { Color(android.graphics.Color.parseColor(it)) }.getOrNull() } ?: headAccent
                            Box(
                                Modifier
                                    .size(ch.fasrv.fanotes.desk.TREE_MENU_HEAD_DP.dp)
                                    .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.TREE_MENU_HEAD_RADIUS_DP).dp))
                                    .background(LocalStatusInk.current.panelActive),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    treeMenuImage(ch.fasrv.fanotes.desk.treeMenuHeadIcon(folder, node.kind == NoteKind.PDF)),
                                    contentDescription = null,
                                    modifier = Modifier.size(ch.fasrv.fanotes.desk.TREE_MENU_HEAD_ICON_DP.dp),
                                    tint = if (folder) headTint else headAccent,
                                )
                            }
                            Column(Modifier.weight(1f)) {
                                Text(
                                    upperUi(ch.fasrv.fanotes.desk.treeMenuKind(folder, node.kind == NoteKind.PDF)),
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight(750),
                                    letterSpacing = 0.07.em,
                                    color = LocalStatusInk.current.muted,
                                )
                                Text(node.name, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurface)
                            }
                        }
                        Box(Modifier.fillMaxWidth().height(1.dp).background(MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)))
                        if (folder) {
                            TreeMenuLabel(ch.fasrv.fanotes.desk.TREE_MENU_CREATE)
                            TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_NOTE) { menu = false; onCreateNoteIn(node.path) }
                            TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_PDF) { menu = false; onImportPdfIn(node.path) }
                            TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_BOOK) { menu = false; onImportBook(node.path) }
                            if (node.path in bookFolders) TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_DETACH, danger = true) { menu = false; onDetachBook(node.path) }
                            TreeMenuItem(localFolderAction(local)) { menu = false; onToggleLocal(node.path) }
                            TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_SUBFOLDER) { menu = false; onCreateFolderIn(node.path) }
                            Box(
                                Modifier
                                    .padding(horizontal = 6.dp, vertical = 5.dp)
                                    .fillMaxWidth()
                                    .height(1.dp)
                                    .background(MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)),
                            )
                            Row(
                                Modifier.padding(horizontal = 7.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(Icons.Filled.Palette, contentDescription = null, modifier = Modifier.size(14.dp), tint = LocalStatusInk.current.muted)
                                Text(
                                    upperUi(ch.fasrv.fanotes.desk.FOLDER_COLOR_MENU),
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight(700),
                                    letterSpacing = 0.05.em,
                                    color = LocalStatusInk.current.muted,
                                )
                            }
                            val swatchRows = (ch.fasrv.fanotes.desk.FOLDER_COLOR_CHOICES.map { it as String? } + listOf(null))
                                .chunked(ch.fasrv.fanotes.desk.FOLDER_SWATCH_COLUMNS)
                            swatchRows.forEach { row ->
                                Row(
                                    Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                    horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.FOLDER_SWATCH_GAP_DP.dp),
                                ) {
                                    row.forEach { color ->
                                        if (color == null) {
                                            Box(
                                                Modifier
                                                    .size(ch.fasrv.fanotes.desk.FOLDER_SWATCH_DP.dp)
                                                    .clip(CircleShape)
                                                    .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.PREVIEW_BORDER_STRONG_ALPHA), CircleShape)
                                                    .background(MaterialTheme.colorScheme.surface)
                                                    .clickable(onClickLabel = ch.fasrv.fanotes.desk.FOLDER_COLOR_CLEAR) {
                                                        onFolderColor(node.path, null)
                                                        menu = false
                                                    },
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                Icon(Icons.Filled.Close, contentDescription = ui(ch.fasrv.fanotes.desk.FOLDER_COLOR_REMOVE), modifier = Modifier.size(12.dp), tint = LocalStatusInk.current.muted)
                                            }
                                        } else {
                                            val selectedColor = folderColor == color
                                            Box(
                                                Modifier
                                                    .size(ch.fasrv.fanotes.desk.FOLDER_SWATCH_DP.dp)
                                                    .clip(CircleShape)
                                                    .border(
                                                        2.dp,
                                                        if (selectedColor) MaterialTheme.colorScheme.onSurface else Color(android.graphics.Color.parseColor(color)).copy(alpha = 0.28f),
                                                        CircleShape,
                                                    )
                                                    .background(Color(android.graphics.Color.parseColor(color)))
                                                    .clickable(onClickLabel = ui("Ordnerfarbe $color")) {
                                                        onFolderColor(node.path, color)
                                                        menu = false
                                                    },
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                if (selectedColor) {
                                                    Text("✓", fontSize = 12.sp, color = Color(android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.accentInk(color))))
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            Box(
                                Modifier
                                    .padding(horizontal = 6.dp, vertical = 5.dp)
                                    .fillMaxWidth()
                                    .height(1.dp)
                                    .background(MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)),
                            )
                        } else {
                            TreeMenuLabel(ch.fasrv.fanotes.desk.TREE_MENU_OPEN)
                            TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_SPLIT) { menu = false; onOpenSplit(node.path) }
                        }
                        TreeMenuLabel(ch.fasrv.fanotes.desk.TREE_MENU_MANAGE)
                        TreeMenuItem(ch.fasrv.fanotes.desk.TREE_SELECT_START) { menu = false; treeSelect.start(node.path) }
                        TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_RENAME) { menu = false; onRename(node.path, node.name) }
                        TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_MOVE) { menu = false; onMove(node.path) }
                        if (!folder) TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_DUPLICATE) { menu = false; onDuplicate(node.path) }
                        if (!folder) TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_WIKI) { menu = false; onCopyWiki(node.path) }
                        TreeMenuItem(ch.fasrv.fanotes.desk.TREE_MENU_DELETE, danger = true) { menu = false; onDelete(node.path, folder, node.name) }
                    }
                }
            }
        }
    }
    if (openFolder && node.children.isEmpty()) {
        val actionInteraction = remember(node.path) { androidx.compose.foundation.interaction.MutableInteractionSource() }
        val actionHot by actionInteraction.collectIsHoveredAsState()
        val actionPressed by actionInteraction.collectIsPressedAsState()
        val actionActive = actionHot || actionPressed
        androidx.compose.runtime.DisposableEffect(node.path) {
            onDispose { onEmptyBounds(node.path, null) }
        }
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = ch.fasrv.fanotes.desk.TREE_EMPTY_MIN_DP.dp)
                .then(
                    if (dropHere) {
                        Modifier.border(
                            1.dp,
                            MaterialTheme.colorScheme.primary.copy(alpha = ch.fasrv.fanotes.desk.TREE_DROP_BORDER_ALPHA),
                        )
                    } else {
                        Modifier
                    },
                )
                .background(
                    if (dropHere) MaterialTheme.colorScheme.primary.copy(alpha = ch.fasrv.fanotes.desk.TREE_DROP_ALPHA)
                    else Color.Transparent,
                )
                .onGloballyPositioned {
                    val bounds = it.boundsInRoot()
                    onEmptyBounds(
                        node.path,
                        TreeRowBox(node.path, true, TreeBox(bounds.left, bounds.top, bounds.right, bounds.bottom)),
                    )
                }
                .padding(start = ch.fasrv.fanotes.desk.treeEmptyIndentDp(depth).dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.TREE_EMPTY_GAP_DP.dp),
        ) {
            Text(
                ui("Leer"),
                fontSize = 12.sp,
                fontStyle = FontStyle.Italic,
                color = LocalStatusInk.current.muted,
            )
            Box(
                Modifier
                    .height(ch.fasrv.fanotes.desk.TREE_EMPTY_ACTION_DP.dp)
                    .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.TREE_EMPTY_ACTION_RADIUS_DP).dp))
                    .background(if (actionActive) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent)
                    .clickable(
                        interactionSource = actionInteraction,
                        indication = null,
                        onClickLabel = ui("Unterordner anlegen"),
                    ) { onCreateFolderIn(node.path) }
                    .padding(horizontal = ch.fasrv.fanotes.desk.TREE_EMPTY_ACTION_PAD_DP.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    ui("Unterordner anlegen"),
                    fontSize = 12.sp,
                    fontStyle = FontStyle.Normal,
                    color = if (actionActive) MaterialTheme.colorScheme.onSurface else LocalStatusInk.current.soft,
                )
            }
        }
    }
    if (openFolder) {
        node.children.forEach {
            NoteRow(
                it, selected, splitPath, treeFocus, colors, expanded, onOpen, onDelete, onDuplicate, onCopyWiki, onRename, renamingPath, onCommitRename, onCancelRename, onMove, onFolderColor, onToggleFolder, onOpenSplit,
                onCreateNoteIn, onCreateFolderIn, bookFolders, onImportPdfIn, onImportBook, onDetachBook,
                onTreeFocus,
                localFolders, onToggleLocal, compact, rowHeightDp, radiusDp,
                dragPath = dragPath,
                dropDest = dropDest,
                onRowBounds = onRowBounds,
                onEmptyBounds = onEmptyBounds,
                onDragStart = onDragStart,
                onDrag = onDrag,
                onDragEnd = onDragEnd,
                onDragCancel = onDragCancel,
                depth = depth + 1,
            )
        }
    }
}

@Composable
private fun NoteWithSplit(
    rows: Boolean,
    ratio: Double,
    onRatio: (Double) -> Unit,
    model: FaNotesViewModel,
    tool: InkTool,
    style: ch.fasrv.fanotes.ink.StrokeStyle,
    finger: Boolean,
    modifier: Modifier,
    page: @Composable (Modifier) -> Unit,
) {
    val split = model.splitPath.collectAsStateWithLifecycle().value
    if (split == null) {
        page(modifier)
        return
    }
    var live by remember(ratio) { mutableStateOf(ratio) }
    val ratioNow = remember { object { var value: Double = ratio } }
    ratioNow.value = live
    BoxWithConstraints(modifier) {
        val density = LocalDensity.current
        val totalPx = if (rows) constraints.maxHeight.toDouble() else constraints.maxWidth.toDouble()
        val dividerPx = with(density) { 8.dp.toPx().toDouble() }
        val firstPx = ch.fasrv.fanotes.desk.splitFirstPaneSize(totalPx, dividerPx, live, density.density.toDouble())
        val first = with(density) { firstPx.toFloat().toDp() }
        var box by remember { mutableStateOf(androidx.compose.ui.unit.IntSize.Zero) }
        val positioned = Modifier.fillMaxSize().onGloballyPositioned { box = it.size }
        if (rows) {
            Column(positioned) {
                page(Modifier.height(first).fillMaxWidth())
                SplitDivider(true, box, live, { ratioNow.value = it; live = it }, { onRatio(ratioNow.value) }, { ratioNow.value = 0.5; live = 0.5; onRatio(0.5) })
                SplitPane(model, tool, style, finger, Modifier.weight(1f).fillMaxWidth())
            }
        } else {
            Row(positioned) {
                page(Modifier.width(first).fillMaxHeight())
                SplitDivider(false, box, live, { ratioNow.value = it; live = it }, { onRatio(ratioNow.value) }, { ratioNow.value = 0.5; live = 0.5; onRatio(0.5) })
                SplitPane(model, tool, style, finger, Modifier.weight(1f).fillMaxHeight())
            }
        }
    }
}

@Composable
private fun SplitDivider(
    rows: Boolean,
    box: androidx.compose.ui.unit.IntSize,
    ratio: Double,
    onLive: (Double) -> Unit,
    onCommit: () -> Unit,
    onReset: () -> Unit,
) {
    val liveChange = androidx.compose.runtime.rememberUpdatedState(onLive)
    val commitChange = androidx.compose.runtime.rememberUpdatedState(onCommit)
    val resetChange = androidx.compose.runtime.rememberUpdatedState(onReset)
    val ratioNow = androidx.compose.runtime.rememberUpdatedState(ratio)
    val boxState = androidx.compose.runtime.rememberUpdatedState(box)
    Box(
        Modifier
            .then(if (rows) Modifier.fillMaxWidth().height(LocalTouch.current.dividerLayoutDp.dp) else Modifier.fillMaxHeight().width(LocalTouch.current.dividerLayoutDp.dp))
            .semantics { contentDescription = ui("Teilung anpassen") }
            .focusable()
            .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                val name = when (event.key) {
                    Key.DirectionLeft -> "left"
                    Key.DirectionRight -> "right"
                    Key.DirectionUp -> "up"
                    Key.DirectionDown -> "down"
                    Key.MoveHome -> "home"
                    Key.MoveEnd -> "end"
                    Key.Enter, Key.NumPadEnter -> "enter"
                    else -> return@onPreviewKeyEvent false
                }
                val next = ch.fasrv.fanotes.desk.splitDividerRatio(rows, name, ratioNow.value) ?: return@onPreviewKeyEvent false
                liveChange.value(next)
                commitChange.value()
                true
            }
            .pointerInput(rows) {
                detectTapGestures(onDoubleTap = { resetChange.value() })
            }
            .pointerInput(rows) {
                var current = 0.5
                detectDragGestures(
                    onDragStart = { current = ratioNow.value },
                    onDragEnd = { commitChange.value() },
                    onDrag = { change, drag ->
                        val size = boxState.value
                        val total = (if (rows) size.height else size.width).coerceAtLeast(1)
                        val delta = if (rows) drag.y else drag.x
                        current = ch.fasrv.fanotes.desk.clampSplitRatio(current + delta / total.toDouble())
                        liveChange.value(current)
                        change.consume()
                    },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .then(if (rows) Modifier.fillMaxWidth().height(ch.fasrv.fanotes.desk.SPLIT_DIVIDER_DP.dp) else Modifier.fillMaxHeight().width(ch.fasrv.fanotes.desk.SPLIT_DIVIDER_DP.dp))
                .background(MaterialTheme.colorScheme.outline.copy(alpha = 0.45f)),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .then(if (rows) Modifier.width(28.dp).height(3.dp) else Modifier.width(3.dp).height(28.dp))
                    .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.55f)),
            )
        }
    }
}

@Composable
internal fun SplitPane(
    model: FaNotesViewModel,
    tool: InkTool,
    style: ch.fasrv.fanotes.ink.StrokeStyle,
    finger: Boolean,
    modifier: Modifier,
) {
    val path = model.splitPath.collectAsStateWithLifecycle().value
    val markdown = model.splitMarkdown.collectAsStateWithLifecycle().value
    val folded = model.splitFolded.collectAsStateWithLifecycle().value
    val composed = ch.fasrv.fanotes.desk.markdownWithFolds(markdown, folded)
    val splitUnsaved = model.splitUnsaved.collectAsStateWithLifecycle().value
    val spellingEpoch by model.spellingEpoch.collectAsStateWithLifecycle()
    val spellOn = model.deskSettings.collectAsStateWithLifecycle().value["spellcheck"] != "off"
    val spellWave = MaterialTheme.colorScheme.error.toArgb()
    val spellInk = MaterialTheme.colorScheme.onSurface.toArgb()
    val spellPaper = MaterialTheme.colorScheme.surface.toArgb()
    val title = path?.let { ch.fasrv.fanotes.vault.titleOf(it) }.orEmpty()
    val editable by model.splitEditable.collectAsStateWithLifecycle()
    val unloaded = model.splitUnloaded.collectAsStateWithLifecycle().value?.takeIf { it.path == path }
    // Not by its path: the note stays the same when it is renamed or moved while somebody writes in it.
    val turn = model.splitTurn
    var typing by remember(turn, editable) { mutableStateOf(false) }
    val splitHistory = remember(turn) { ch.fasrv.fanotes.desk.EditorHistory() }
    var splitEditor by remember(turn) { mutableStateOf<SplitEditorView?>(null) }
    val splitImages by model.splitPaperImages.collectAsStateWithLifecycle()
    val splitBackdrop by model.splitBackdrop.collectAsStateWithLifecycle()
    val inkToken by model.splitCanvasToken.collectAsStateWithLifecycle()
    val drawnInk = remember { intArrayOf(inkToken) }
    val isPdf = path?.endsWith(".pdf", ignoreCase = true) == true
    Column(modifier) {
        Row(Modifier.padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title.ifBlank { ui("Zweite Spalte") }, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f).widthIn(min = 96.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (splitUnsaved) {
                Box(
                    Modifier
                        .padding(end = 6.dp)
                        .size(6.dp)
                        .clip(androidx.compose.foundation.shape.CircleShape)
                        .background(MaterialTheme.colorScheme.primary)
                        .semantics { contentDescription = ui("Noch nicht gespeichert") },
                )
            }
            // Narrow panes: the title keeps a readable minimum and the actions scroll instead of squeezing it.
            Row(Modifier.weight(2f, fill = false).horizontalScroll(androidx.compose.foundation.rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                if (!isPdf && editable) TextButton(onClick = { typing = !typing }) { Text(ui(if (typing) "Stift" else "Text")) }
                if (typing && !isPdf) TextButton(onClick = { splitEditor?.selectNext() }) { Text(ui("Nächstes")) }
                TextButton(onClick = { model.swapSplit() }) { Text(ui("Tauschen")) }
                TextButton(onClick = { model.toggleSplitOrientation() }) { Text(ui("Drehen")) }
                TextButton(onClick = { model.promoteSplit() }) { Text(ui("Einzeln")) }
                TextButton(onClick = { model.closeSplit() }) { Text(ui("Schließen")) }
            }
        }
        if (unloaded != null) UnloadedBanner(unloaded, model.sync.collectAsStateWithLifecycle().value.status == ch.fasrv.fanotes.sync.SyncStatus.SYNCING, model::loadSplitAgain, { model.givePdfItsOwnName(unloaded.path) })
        Box(Modifier.weight(1f).fillMaxWidth()) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { context ->
                InkSurfaceView(context).apply {
                    session = model.splitSession
                    splitPane = true
                    notesSheet = model::splitHasSheet
                    showMarkdown = true
                    onChanged = { model.splitChanged() }
                    onRefusedPen = model::splitPenRefused
                }
            },
            update = update@{ view ->
                // The split was closed: this pane goes with the next frame, and until then it belongs to the note it shows.
                if (model.splitPath.value == null) return@update
                val shownSplit = model.shownSplit
                val path = freshest(path, model.splitPath.value)
                val visible = splitVisible(model, markdown, folded, composed)
                view.session = model.splitSession
                view.readOnly = !editable
                // The pane may have drawn itself before its note was read (a restored split): its picture of the page is old then.
                if (drawnInk[0] != inkToken) {
                    drawnInk[0] = inkToken
                    view.refresh()
                }
                val metrics = ch.fasrv.fanotes.desk.editorMetrics(model.effectiveDesk())
                view.editorFontPx = metrics.fontSizePx * view.resources.configuration.fontScale
                view.editorLineHeight = metrics.lineHeight.toFloat()
                view.contentWidthPx = metrics.contentWidthPx.toFloat()
                view.readableLineLength = metrics.readableLineLength
                view.setEditorFont(metrics.editorFontId)
                view.applyWorkspaceKind(model.effectiveDesk()["background"].orEmpty())
                view.showLineNumbers = metrics.showLineNumbers
                view.accentSecondary = android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.normalizeAccentSecondary(model.effectiveDesk()["accent-secondary"]))
                view.zoomMax = metrics.zoomMax.toFloat()
                view.zoomSpeed = metrics.zoomSpeed
                val pen = ch.fasrv.fanotes.desk.penSettings(model.effectiveDesk())
                view.shapeSnapSensitivity = pen.shapeSnap
                view.scribbleSensitivity = pen.scribble
                view.strokeSmoothing = pen.smoothing.toFloat()
                view.tabletButtons = model.effectiveDesk()["tablet-buttons"].orEmpty()
                view.penOnly = ch.fasrv.fanotes.input.penOnlyEnabled(model.effectiveDesk()["pen-only"])
                if (view.markdown != visible) {
                    view.markdown = visible
                    view.invalidate()
                }
                val showText = visible.isNotBlank() && !typing
                if (view.showMarkdown != showText) {
                    // The text can have changed while it was hidden: the picture of the page is drawn again with it.
                    view.showMarkdown = showText
                    view.refresh()
                }
                view.onToggleSection = { model.toggleSplitSection(it) }
                // Weak: the view model outlives the pane.
                val pane = java.lang.ref.WeakReference(view)
                model.beforeSplitChange = { pane.get()?.takeBackRubbing() }
                view.onHistoryRequest = { redo -> if (redo) model.redoSplit() else model.undoSplit() }
                // Drawing here takes the keys from the page beside it, so Ctrl+Z undoes this ink. A text field keeps them.
                view.onPageFocus = { if (view.rootView.findFocus()?.onCheckIsTextEditor() != true) view.requestFocus() }
                view.onFingerTap = { tap ->
                    when (tap) {
                        ch.fasrv.fanotes.input.FingerTapAction.UNDO -> model.undoSplit()
                        ch.fasrv.fanotes.input.FingerTapAction.REDO -> model.redoSplit()
                        ch.fasrv.fanotes.input.FingerTapAction.RESET_ZOOM -> view.resetZoomGesture()
                        ch.fasrv.fanotes.input.FingerTapAction.NONE -> Unit
                    }
                }
                view.inkTool = tool
                view.style = style
                view.fingerDraws = finger
                view.onChanged = { model.splitChanged() }
                view.onTogglePaperTask = { line ->
                    val shown = view.markdown
                    val next = ch.fasrv.fanotes.desk.toggleTask(shown, line)
                    if (next != shown && editable) model.updateSplitVisible(shown, next, shownSplit)
                }
                view.onFollowMarkdown = { target, web, anchor ->
                    openFollowedLink(view.context, model, target, web, anchor)
                }
                if (view.paperImages !== splitImages) view.paperImages = splitImages
                if (view.backdropSource !== splitBackdrop) { view.backdrop = splitBackdrop; view.pageFrames = pdfPageFrames(splitBackdrop); view.invalidate() }
                view.onCamera = camera@{ _, _, _ ->
                    val current = path ?: return@camera
                    val sample = view.cameraSample() ?: return@camera
                    model.rememberPaperCamera(
                        current,
                        sample.zoom,
                        sample.rotation,
                        sample.centreX,
                        sample.centreY,
                        sample.pageWidth,
                        sample.pageHeight,
                        null,
                    )
                }
                if (view.tag != model.splitTurn) {
                    view.tag = model.splitTurn
                    val entry = path?.let { model.recallPaperCamera(it) }
                    // Another note starts at its own place, not where the last one was moved to. The start is no place to remember.
                    val remember = view.onCamera
                    view.onCamera = { _, _, _ -> }
                    view.reload()
                    view.onCamera = remember
                    if (entry != null) {
                        view.restoreCamera(
                            entry.zoom,
                            entry.rotation,
                            entry.centreX,
                            entry.centreY,
                            entry.pageWidth,
                            path.endsWith(".pdf", ignoreCase = true),
                        )
                    }
                }
            },
        )
        if (typing) {
            val metrics = ch.fasrv.fanotes.desk.editorMetrics(model.effectiveDesk())
            AndroidView(
                modifier = Modifier.fillMaxSize().background(Color(0xFFF7F6F3)).padding(16.dp),
                factory = { context ->
                    SplitEditorHost(context).also {
                        it.editor.history = splitHistory
                        splitEditor = it.editor
                    }
                },
                update = { editorHost ->
                    val editor = editorHost.editor
                    val shownSplit = model.shownSplit
                    val visible = splitVisible(model, markdown, folded, composed)
                    val markdown = model.splitMarkdown.value
                    val folded = model.splitFolded.value
                    splitEditor = editor
                    editor.onVisibleEdit = { previous, next -> model.updateSplitVisible(previous, next, shownSplit) }
                    editor.onFollowLink = { target, web, anchor -> openFollowedLink(editor.context, model, target, web, anchor) }
                    if (editor.paperImages !== splitImages) editor.paperImages = splitImages
                    editor.accent = android.graphics.Color.parseColor(
                        ch.fasrv.fanotes.desk.normalizeAccent(model.effectiveDesk()["accent"]),
                    )
                    editor.typeface = loadEditorTypeface(editor.context, metrics.editorFontId)
                    editor.showLineNumbers = metrics.showLineNumbers
                    editor.spelling.configure(
                        spellOn,
                        spellWave,
                        spellInk,
                        spellPaper,
                        spellingEpoch,
                        { model.spellingAcceptedWords() },
                        {},
                        { model.learnSpellingWord(it) },
                        { model.ignoreSpellingWord(it) },
                        spellOn && model.effectiveDesk()["autocorrect"] != "off",
                        { model.spellingDeclined(it) },
                        { model.declineAutocorrectWord(it) },
                    )
                    val fontPx = metrics.fontSizePx * editor.resources.configuration.fontScale
                    editor.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, fontPx)
                    editor.setLineSpacing(0f, metrics.lineHeight.toFloat())
                    applyPaperCaret(editor, editor.accent, fontPx)
                    editor.foldMarkers = ch.fasrv.fanotes.desk.foldMarkerGlyphs(markdown, folded)
                    editor.foldSource = markdown
                    editor.foldState = folded
                    editor.onToggleFold = { model.toggleSplitHeadingAtVisibleLine(it) }
                    editor.onEditorFold = { command, offset -> model.foldSplitCommand(command, offset) }
                    editor.show(visible)
                },
            )
        }
        }
    }
}

/** [now], for an AndroidView update. Naming [composed] there makes a change of it run the update again. */
@Suppress("UNUSED_PARAMETER")
private fun <T> freshest(composed: T, now: T): T = now

/** The split note's text as the pane shows it now; [composed] when nothing changed since. */
private fun splitVisible(model: FaNotesViewModel, markdown: String, folded: Set<Int>, composed: String): String {
    val now = model.splitMarkdown.value
    val folds = model.splitFolded.value
    return if (now === markdown && folds === folded) composed else ch.fasrv.fanotes.desk.markdownWithFolds(now, folds)
}

@Composable
private fun EmptyEditor(
    onCreate: () -> Unit,
    onPdf: () -> Unit,
    onSheet: () -> Unit,
    onPalette: () -> Unit,
    recent: List<Pair<String, String>> = emptyList(),
    onOpenRecent: (String) -> Unit = {},
    modifier: Modifier,
) {
    val accent = Color(ch.fasrv.fanotes.desk.noteTabAccentArgb(MaterialTheme.colorScheme.background.luminance() < 0.5f))
    val ink = LocalStatusInk.current
    Box(modifier, contentAlignment = Alignment.Center) {
        Column(
            Modifier.widthIn(max = ch.fasrv.fanotes.desk.PLACEHOLDER_MAX_DP.dp).padding(ch.fasrv.fanotes.desk.PLACEHOLDER_PAD_DP.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                Modifier.size(ch.fasrv.fanotes.desk.PLACEHOLDER_GLYPH_DP.dp).clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.PLACEHOLDER_GLYPH_RADIUS_DP).dp)).background(MaterialTheme.colorScheme.onSurface),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.AutoMirrored.Filled.MenuBook, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.PLACEHOLDER_GLYPH_ICON_DP.dp), tint = MaterialTheme.colorScheme.background)
            }
            Text(
                upperUi(ch.fasrv.fanotes.desk.PLACEHOLDER_EYEBROW),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 0.08.em,
                color = accent,
                modifier = Modifier.padding(top = 20.dp, bottom = 7.dp),
            )
            Text(
                ui(ch.fasrv.fanotes.desk.PLACEHOLDER_TITLE),
                fontSize = ch.fasrv.fanotes.desk.PLACEHOLDER_TITLE_SP.sp,
                letterSpacing = (-0.03).em,
                color = MaterialTheme.colorScheme.onSurface,
                textAlign = TextAlign.Center,
            )
            Text(
                ui(ch.fasrv.fanotes.desk.PLACEHOLDER_BODY),
                fontSize = ch.fasrv.fanotes.desk.PLACEHOLDER_BODY_SP.sp,
                lineHeight = 21.sp,
                color = ink.muted,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 8.dp, bottom = 20.dp),
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                EmptyEditorButton(ch.fasrv.fanotes.desk.PLACEHOLDER_NOTE, Icons.AutoMirrored.Filled.NoteAdd, primary = true, onClick = onCreate)
                EmptyEditorButton(ch.fasrv.fanotes.desk.PLACEHOLDER_PDF, Icons.Filled.Description, primary = false, onClick = onPdf)
                EmptyEditorButton(ch.fasrv.fanotes.desk.PLACEHOLDER_SHEET, Icons.Filled.FileUpload, primary = false, onClick = onSheet)
            }
            Row(
                Modifier.padding(top = 16.dp).clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(7).dp)).clickable(onClick = onPalette).padding(horizontal = 7.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(Icons.Filled.Search, contentDescription = null, modifier = Modifier.size(13.dp), tint = ink.muted)
                Text(ui(if (hasHardwareKeyboard()) ch.fasrv.fanotes.desk.PLACEHOLDER_COMMAND else "Alle Aktionen"), fontSize = 12.sp, color = ink.muted)
            }
            if (recent.isNotEmpty()) {
                Text(
                    ui("Zuletzt geöffnete Notizen"),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = ink.muted,
                    modifier = Modifier.padding(top = 18.dp, bottom = 6.dp),
                )
                recent.forEach { (path, title) ->
                    Text(
                        title,
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(6).dp))
                            .clickable { onOpenRecent(path) }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun EmptyEditorButton(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    primary: Boolean,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(6).dp)
    val fill = if (primary) MaterialTheme.colorScheme.onSurface else LocalStatusInk.current.panelStrong
    val ink = if (primary) MaterialTheme.colorScheme.background else LocalStatusInk.current.soft
    val border = if (primary) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.PREVIEW_BORDER_STRONG_ALPHA)
    Row(
        Modifier.height(31.dp).clip(shape).background(fill).border(1.dp, border, shape).clickable(onClick = onClick).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(14.dp), tint = ink)
        Text(ui(label), fontSize = 12.sp, fontWeight = FontWeight.Medium, color = ink)
    }
}

@Composable
private fun NotePage(
    model: FaNotesViewModel,
    tool: InkTool,
    style: ch.fasrv.fanotes.ink.StrokeStyle,
    finger: Boolean,
    textMode: Boolean,
    markdown: String,
    backdrop: List<BackdropSlice>,
    token: Int,
    path: String?,
    syncText: String,
    syncBusy: Boolean,
    onSync: () -> Unit,
    onToggleRail: () -> Unit,
    onEditBox: (String) -> Unit,
    editingBox: String?,
    onCloseBox: () -> Unit,
    onMath: () -> Unit,
    modifier: Modifier,
    showRelations: Boolean = true,
    onExportPdf: () -> Unit = {},
    onImportSheet: () -> Unit = {},
    onImportPdf: () -> Unit = {},
    onCreateNote: () -> Unit = {},
    onPalette: () -> Unit = {},
    onDownload: () -> Unit = {},
    onDeskShortcut: (String) -> Unit = {},
) {
    val noteKind = model.open.collectAsStateWithLifecycle().value?.kind
    val showGoto by model.showGotoLine.collectAsStateWithLifecycle()
    val editorMenu by model.editorMenu.collectAsStateWithLifecycle()
    val focus = model.deskSettings.collectAsStateWithLifecycle().value["focus"] == "on"
    val unloaded = model.unloaded.collectAsStateWithLifecycle().value
    Box(modifier) {
        if (path == null && unloaded != null) {
            UnloadedPage(model, unloaded, markdown, backdrop, token, Modifier.fillMaxSize())
        } else if (path == null) {
            EmptyEditor(
                onCreateNote,
                onImportPdf,
                onImportSheet,
                onPalette,
                recent = model.recentNotePaths().map { recentPath -> recentPath to recentPath.substringAfterLast('/').substringBeforeLast('.') },
                onOpenRecent = { model.openPath(it) },
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            PageSurface(
                model = model,
                tool = tool,
                style = style,
                finger = finger,
                textMode = textMode,
                markdown = markdown,
                backdrop = backdrop,
                token = token,
                path = path,
                paper = model.session.document.paperStyle,
                syncText = syncText,
                syncBusy = syncBusy,
                dark = ch.fasrv.fanotes.desk.themePalette(model.effectiveDesk()["theme"], isSystemInDarkTheme()).dark,
                theme = model.effectiveDesk()["theme"].orEmpty(),
                systemDark = isSystemInDarkTheme(),
                onSync = onSync,
                onToggleRail = onToggleRail,
                onEditBox = onEditBox,
                editingBox = editingBox,
                onCloseBox = onCloseBox,
                onMath = onMath,
                onDeskShortcut = onDeskShortcut,
                modifier = Modifier.fillMaxSize(),
            )
        }
        if (path != null && (editorMenu == "study-tasks" || editorMenu == "study-marks")) {
            StudySheet(model, editorMenu.orEmpty(), Modifier.align(Alignment.BottomCenter))
        } else if (path != null && editorMenu != null) {
            Column(
                Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    // The title and status pills (in focus mode the button that ends it) float over the top of the page.
                    .padding(top = ch.fasrv.fanotes.desk.pagePanelTopDp(focus).dp)
                    .background(MaterialTheme.colorScheme.surface)
                    .keepsTouches()
                    .padding(horizontal = 8.dp, vertical = 4.dp),
            ) {
                if (ch.fasrv.fanotes.desk.editorMenuHasHeader(editorMenu, noteKind == NoteKind.PDF)) Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        ch.fasrv.fanotes.desk.ChromeText.ui(
                            when (editorMenu) {
                                "tags" -> "Tag hinzufügen"
                                "search" -> "Im Text suchen …"
                                "more" -> "Mehr"
                                "study-insert" -> "Lernblock einfügen"
                                "pdf-outline" -> "Gliederung"
                                "pdf-thumbs" -> "Seiten"
                                else -> "Werkzeuge"
                            },
                        ),
                        modifier = Modifier.weight(1f),
                        fontWeight = FontWeight.SemiBold,
                    )
                    TextButton(onClick = { model.openEditorMenu(null) }) { Text(ch.fasrv.fanotes.desk.ChromeText.ui("Schließen")) }
                }
                when (editorMenu) {
                    "tags" -> NoteTagBar(model)
                    "search" -> if (noteKind == NoteKind.PDF) PdfSearchBar(model) else NoteSearchBar(model)
                    "pdf-search" -> PdfSearchBar(model)
                    "pdf-thumbs" -> PdfThumbStrip(model)
                    "pdf-outline" -> PdfOutlinePanel(model)
                    "pdf-password" -> PdfPasswordPrompt(model)
                    "more" -> Column(Modifier.verticalScroll(rememberScrollState())) { EditorMoreMenu(model, noteKind, backdrop, showRelations, onExportPdf, onDownload, onImportSheet) }
                    "study-insert" -> StudyInsertMenu(model)
                    else -> Unit
                }
                if (noteKind == NoteKind.PDF && editorMenu == "pdf-search") PdfQuoteMarks(model)
            }
        }
        StudyBlockDialog(model)
        if (path != null && noteKind != NoteKind.PDF) {
            // The card sits bottom-right; a right-hand pen rail stays reachable beside it.
            val railRight = ch.fasrv.fanotes.desk.toolbarPosition(model.effectiveDesk()["toolbar-position"]) == ch.fasrv.fanotes.desk.ToolbarPosition.SIDE_RIGHT
            RecognitionOverlays(model, Modifier.align(Alignment.BottomEnd).padding(end = if (railRight) ch.fasrv.fanotes.desk.TOUCH_RAIL_DP.dp else 0.dp))
        }
        if (showGoto) {
            GotoLineDialog { input ->
                model.closeGotoLine()
                if (input != null) model.requestGotoLine(input)
            }
        }
    }
}

@Composable
private fun EditorMoreMenu(
    model: FaNotesViewModel,
    noteKind: NoteKind?,
    backdrop: List<BackdropSlice>,
    showRelations: Boolean,
    onExportPdf: () -> Unit,
    onDownload: () -> Unit,
    onImportSheet: () -> Unit,
) {
    // Grouped like a sheet: what goes on the page, what leaves the app, handwriting, imports, navigation.
    MoreGroup("In die Notiz") {
        MoreAction("Textfeld einfügen") { model.performDesktopCommand("text-field") }
        MoreAction("Blatt", onImportSheet)
        MoreAction("Notiz einfügen") {
            model.openEditorMenu(null)
            model.noteInsert.open()
        }
        // A handwriting section (desktop "Abschnitt"): the next tap on the sheet places its header.
        if (noteKind != NoteKind.PDF) MoreAction("Abschnitt") {
            model.openEditorMenu(null)
            model.setPlacingSection(true)
        }
    }
    MoreGroup("Teilen und Exportieren") {
        // The share link uploads the note's text and ink, not the PDF: a PDF note would reach the reader as ink on a blank page (A-46).
        if (noteKind != NoteKind.PDF) MoreAction("Link teilen") { model.open.value?.path?.let { model.shares.openDialog(it) } }
        MoreAction("Als PDF exportieren", onExportPdf)
        MoreAction("Herunterladen", onDownload)
        MoreAction("Notiz als LaTeX-Code exportieren") { model.performDesktopCommand("export-latex") }
    }
    MoreGroup("Handschrift") {
        if (noteKind != NoteKind.PDF) {
            TextButton(onClick = { model.recognition.startConversion(selectionOnly = false) }, modifier = Modifier.heightIn(min = 48.dp)) { Text(ch.fasrv.fanotes.recognition.recognitionUi("Konvertieren")) }
        }
        MoreAction("GlyphenWerk öffnen") { model.performDesktopCommand("glyphenwerk") }
    }
    // Rarely needed, so these live here and not in the pen bar; a tool that is on shows in the bar until it is turned off.
    MoreGroup("Werkzeuge") {
        MoreAction("Laser") { model.runPageTool("laser") }
        // Rectangle select: the pen quick menu offers it too, but that menu opens only for a pen, not a finger.
        MoreAction("Verschieben") { model.runPageTool("select") }
        MoreAction("Geodreieck") { model.runPageTool("setsquare") }
        MoreAction("Zirkel") { model.runPageTool("compass") }
        MoreAction("Figuren") { model.runPageTool("figures") }
        MoreAction("Graph") { model.runPageTool("graph") }
        if (noteKind != NoteKind.PDF) MoreAction("Mittelpunkt") { model.runPageTool("midpoint") }
        MoreAction("Nur Stift") { model.runPageTool("pen-only") }
    }
    if (DESKTOP_ONLY_TOOLS) MoreGroup("Importieren") {
        MoreAction("Microsoft OneNote importieren") { model.performDesktopCommand("onenote-import") }
        MoreAction("Add-on-Store") { model.performDesktopCommand("addon-store") }
    }
    MoreGroup("Navigation") {
        MoreAction("Gehe zu Zeile") { model.openGotoLine() }
    }
    val sheets = backdrop.filter { it.worksheetId.isNotEmpty() }.distinctBy { it.worksheetId }
    val placingSheetText by model.worksheetTextPlacing.collectAsStateWithLifecycle()
    if (sheets.isNotEmpty()) {
        TextButton(onClick = { model.toggleWorksheetText() }) {
            Text(ch.fasrv.fanotes.desk.ChromeText.ui(if (placingSheetText) "Auf Seite platzieren" else "Textfeld"))
        }
    }
    sheets.filter { it.placement != null }.forEach { slice ->
        // A placed picture: step it around the sheet (paper widths, same clamp as the desktop).
        val step = 0.05
        Text(
            ch.fasrv.fanotes.desk.presentNoteText(slice.label.ifBlank { ch.fasrv.fanotes.desk.ChromeText.ui("Arbeitsblatt") }),
            fontSize = 12.sp,
            modifier = Modifier.padding(top = 6.dp, start = 4.dp),
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            MoreAction("◀") { model.nudgeWorksheetImage(slice.worksheetId, -step, 0.0, 0.0) }
            MoreAction("▶") { model.nudgeWorksheetImage(slice.worksheetId, step, 0.0, 0.0) }
            MoreAction("▲") { model.nudgeWorksheetImage(slice.worksheetId, 0.0, -step, 0.0) }
            MoreAction("▼") { model.nudgeWorksheetImage(slice.worksheetId, 0.0, step, 0.0) }
            MoreAction("−") { model.nudgeWorksheetImage(slice.worksheetId, 0.0, 0.0, -step) }
            MoreAction("+") { model.nudgeWorksheetImage(slice.worksheetId, 0.0, 0.0, step) }
        }
    }
    sheets.forEach { slice ->
        TextButton(onClick = { model.removeWorksheet(slice.worksheetId) }) {
            Text(ch.fasrv.fanotes.desk.worksheetRemoveLabel(ch.fasrv.fanotes.desk.presentNoteText(slice.label)) { ch.fasrv.fanotes.desk.ChromeText.ui(it) })
        }
    }
    if (noteKind != NoteKind.PDF) MarginTranscript(model)
    if (showRelations) NoteRelations(model) { model.openPath(it); model.showDestination("notes") }
}

@Composable
private fun MoreGroup(title: String, content: @Composable () -> Unit) {
    Text(
        ch.fasrv.fanotes.desk.ChromeText.ui(title),
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
        color = LocalStatusInk.current.muted,
        modifier = Modifier.padding(top = 6.dp, start = 4.dp),
    )
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) { content() }
}

@Composable
private fun MoreAction(label: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.heightIn(min = 48.dp)) { Text(ch.fasrv.fanotes.desk.ChromeText.ui(label)) }
}

/** Asks the picker or the camera for a picture for a note; null: no note is open. */
private class StudyPictures(val pick: (StudyTarget?) -> Unit, val photograph: (StudyTarget?) -> Unit)

private val LocalStudyPictures = androidx.compose.runtime.staticCompositionLocalOf { StudyPictures({}, {}) }

/**
 * The picker and the camera belong to the window, not to the page: the page can be gone when they answer (its note was closed
 * or removed, another folder was opened), and an answer nobody waits for is lost.
 */
@Composable
private fun rememberStudyPictures(model: FaNotesViewModel): StudyPictures {
    // The note and page a picture is being picked for; saved, because the app can be killed while the picker is in front.
    var studyTarget by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf<String?>(null) }
    val picker = androidx.activity.compose.rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val target = studyTarget
        studyTarget = null
        if (uri != null) StudyTarget.of(target)?.let { model.importStudyImage(uri, it) }
    }
    val context = androidx.compose.ui.platform.LocalContext.current
    // The file of a photo being taken; saved so a recreated activity can still import it. Its note is written beside it.
    var cameraTarget by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) {
        // Drop photos left by an interrupted capture (the pending one is kept).
        val keep = cameraTarget
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { model.studyPhotos.tidy(keep) }
    }
    val camera = androidx.activity.compose.rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
        val target = cameraTarget
        cameraTarget = ""
        if (target.isEmpty()) return@rememberLauncherForActivityResult
        val file = java.io.File(target)
        if (saved) model.importStudyPhoto(file) else model.studyPhotos.drop(file)
    }
    return remember(model, context, picker, camera) {
        StudyPictures(
            pick = { target ->
                if (target != null) {
                    studyTarget = target.text()
                    picker.launch(arrayOf("image/png", "image/jpeg", "image/webp", "image/*"))
                }
            },
            photograph = { target ->
                val file = target?.let(model.studyPhotos::begin)
                if (file == null) model.message.value = PHOTO_IMPOSSIBLE_NOTICE
                else {
                    cameraTarget = file.path
                    try {
                        camera.launch(androidx.core.content.FileProvider.getUriForFile(context, "${context.packageName}.files", file))
                    } catch (error: Exception) {
                        cameraTarget = ""
                        model.studyPhotos.drop(file)
                        model.message.value = if (error is android.content.ActivityNotFoundException) "Keine Kamera-App gefunden." else PHOTO_IMPOSSIBLE_NOTICE
                    }
                }
            },
        )
    }
}

@Composable
private fun PageSurface(
    model: FaNotesViewModel,
    tool: InkTool,
    style: ch.fasrv.fanotes.ink.StrokeStyle,
    finger: Boolean,
    textMode: Boolean,
    markdown: String,
    backdrop: List<BackdropSlice>,
    token: Int,
    path: String?,
    paper: String,
    syncText: String,
    syncBusy: Boolean,
    dark: Boolean,
    theme: String,
    systemDark: Boolean,
    onSync: () -> Unit,
    onToggleRail: () -> Unit,
    onEditBox: (String) -> Unit,
    editingBox: String?,
    onCloseBox: () -> Unit,
    onMath: () -> Unit,
        onDeskShortcut: (String) -> Unit,
        modifier: Modifier,
) {
    val pagePanel by model.editorMenu.collectAsStateWithLifecycle()
    val pageSearchHits by model.noteSearchHits.collectAsStateWithLifecycle()
    val marksSearchHit = pagePanel == "search" && pageSearchHits.isNotEmpty()
    val deskNow by model.deskSettings.collectAsStateWithLifecycle()
    val spellOn = deskNow["spellcheck"] != "off"
    // Read here, not inside the AndroidView update block, so a change recomposes the page and reaches the view.
    val focusOn = deskNow["focus"] == "on"
    val toolbarPositionRaw = model.effectiveDesk()["toolbar-position"]
    val toolbarFloatRaw = model.effectiveDesk()["toolbar-float"]
    val slotStart = BarSlot.startPx
    val slotEnd = BarSlot.endPx
    val slotRow = BarSlot.rowPx
    val spellingEpoch by model.spellingEpoch.collectAsStateWithLifecycle()
    val spellWave = MaterialTheme.colorScheme.error.toArgb()
    val spellInk = MaterialTheme.colorScheme.onSurface.toArgb()
    val spellPaper = MaterialTheme.colorScheme.surface.toArgb()
    var bound by remember { mutableStateOf("") }
    var inkNotice by remember { mutableStateOf<ch.fasrv.fanotes.ink.InkNotice?>(null) }
    var noticeSpot by remember { mutableStateOf(ch.fasrv.fanotes.desk.NoticeSpot(0, 0, 0)) }
    // A notice belongs to the note it was shown on.
    androidx.compose.runtime.LaunchedEffect(path) { inkNotice = null }
    val links by model.noteLinks.collectAsStateWithLifecycle()
    val paperImages by model.paperImages.collectAsStateWithLifecycle()
    val boxes by model.worksheetBoxes.collectAsStateWithLifecycle()
    val highlights by model.worksheetHighlights.collectAsStateWithLifecycle()
    val outlineJump by model.outlineJump.collectAsStateWithLifecycle()
    val gotoLineInput by model.gotoLineInput.collectAsStateWithLifecycle()
    val taskToggleRequest by model.taskToggleRequest.collectAsStateWithLifecycle()
    val foldedHeadings by model.foldedHeadings.collectAsStateWithLifecycle()
    val clearLink by model.clearLinkRequest.collectAsStateWithLifecycle()
    val placeLinkRequest by model.placeLinkRequest.collectAsStateWithLifecycle()
    val placeTextFieldRequest by model.placeTextFieldRequest.collectAsStateWithLifecycle()
    val worksheetTextRequest by model.worksheetTextRequest.collectAsStateWithLifecycle()
    val noteFields by model.noteTextFields.collectAsStateWithLifecycle()
    val noteFieldFocus by model.noteTextFieldFocus.collectAsStateWithLifecycle()
    // Whole-note scans follow the typing pause in large notes.
    val settledMarkdown by model.settledMarkdown.collectAsStateWithLifecycle()
    val pdfMarks = remember(settledMarkdown) { ch.fasrv.fanotes.desk.readPdfMarks(settledMarkdown) }
    val studyItems by model.studyAnnotations.collectAsStateWithLifecycle()
    val studyHistory by model.studyHistory.collectAsStateWithLifecycle()
    // Tool, selection, measure points, crop and open label editor of the Lernen menu survive a recreated activity.
    val studyState = androidx.compose.runtime.saveable.rememberSaveable(saver = StudyStateBox.Saver) { StudyStateBox() }
    val studyPictures = LocalStudyPictures.current
    val pdfCamera by model.pdfCameraCommand.collectAsStateWithLifecycle()
    val studyTimer by model.studyTimer.collectAsStateWithLifecycle()
    val timerChip = remember(studyTimer, settledMarkdown) {
        studyTimer?.let { run ->
            ch.fasrv.fanotes.study.readTaskList(settledMarkdown)?.tasks?.firstOrNull { it.id == run.taskId }?.let { task ->
                val name = ch.fasrv.fanotes.desk.ChromeText.ui("Auftrag")
                StudyTimerChip(if (task.number.isNotEmpty()) "$name ${task.number}" else name, task.spentSec, run)
            }
        }
    }
    val sheetReset by model.sheetReset.collectAsStateWithLifecycle()
    var appliedClear by remember { mutableStateOf(0) }
    var appliedPlaceLink by remember { mutableStateOf(0) }
    var appliedPlaceText by remember { mutableStateOf(0) }
    var appliedWorksheetText by remember { mutableStateOf(0) }
    var appliedPdfCamera by remember { mutableStateOf(0) }
    var appliedSheetReset by remember { mutableStateOf(0) }
    val wasPlacingSection = remember { booleanArrayOf(false) }
    Box(modifier) {
    AndroidView(
        modifier = Modifier.matchParentSize(),
        // The view model outlives this page: it must not keep the page (and its Activity) once the page is gone.
        onRelease = { page -> model.detachPage(page) },
        factory = { context ->
            NotePageView(context).apply {
                restoreStudyState(studyState.raw)
                studyState.provider = { studyStateSnapshot() }
                attachSession(model.session)
                ink.onChanged = { model.noteChanged() }
                ink.onEdited = { model.inkEdited() }
                ink.onStroke = { model.recordFinishedStroke(it) }
                ink.onErased = { model.recordErasedStrokes(it) }
                ink.onInkNotice = { inkNotice = it }
                ink.onDismissInkNotice = { inkNotice = null }
                onNoticeSpot = { noticeSpot = it }
                ink.onPageGrew = { prevWidth, prevHeight, nextWidth, nextHeight, padX, padY ->
                    model.pageGrew(prevWidth, prevHeight, nextWidth, nextHeight, padX, padY)
                }
                ink.onPenSample = { x, y -> model.recordPenSample(x, y) }
                ink.onSwipeNote = { model.swipe(it) }
                ink.onEdgeHistory = { model.navigateHistory(it) }
                onUnfoldHeading = { model.unfoldHeading(it) }
            }
        },
        update = update@{ page ->
            // No note is open: this page goes with the next frame, and until then it belongs to the note it shows.
            if (model.open.value == null) return@update
            // The note as it is now, all of it from one moment. What the page sends from here on belongs to this opening of it:
            // another note can be open by then, before the page has heard of it.
            val shown = model.shownPage
            val path = freshest(path, model.open.value?.path)
            val markdown = freshest(markdown, model.markdown.value)
            val foldedHeadings = freshest(foldedHeadings, model.foldedHeadings.value)
            val studyItems = freshest(studyItems, model.studyAnnotations.value)
            val noteFields = freshest(noteFields, model.noteTextFields.value)
            val links = freshest(links, model.noteLinks.value)
            val boxes = freshest(boxes, model.worksheetBoxes.value)
            // Afterwards, when the page has the text too.
            if (page.shows !== shown) page.post { (page.context.findActivity() as? MainActivity)?.pageKeys?.typeHeld() }
            page.shows = shown
            page.attachSession(model.session)
            page.ink.onChanged = { model.noteChanged() }
            model.noteInsert.textHeight = page.ink::textHeightPx
            page.ink.onEdited = { model.inkEdited() }
            page.ink.onStroke = { model.recordFinishedStroke(it) }
            page.ink.onErased = { model.recordErasedStrokes(it) }
            page.ink.onInkNotice = { inkNotice = it }
            page.ink.onDismissInkNotice = { inkNotice = null }
            page.ink.notesSheet = model::noteHasSheet
            page.ink.onPageGrew = { prevWidth, prevHeight, nextWidth, nextHeight, padX, padY ->
                model.pageGrew(prevWidth, prevHeight, nextWidth, nextHeight, padX, padY)
            }
            page.ink.onPenSample = { x, y -> model.recordPenSample(x, y) }
            page.ink.onSwipeNote = { model.swipe(it) }
            page.ink.onEdgeHistory = { model.navigateHistory(it) }
            page.onUnfoldHeading = { model.unfoldHeading(it) }
            model.beforePageChange = { page.ink.takeBackRubbing() }
            page.onToggleHeading = { model.toggleHeadingAtVisibleLine(it) }
            page.onAiSelection = { whole, from, to -> model.aiActions.open(whole, from, to) }
            model.aiEditor = AiEditorBridge(page::editorState, page::applyAiText, page::undoEditor)
            model.attachedPage = page
            model.closePenCard = page::closePenCard
            page.onPenCard = { model.penCardOpen.value = it }
            page.readInk = model.recognition::readArea
            page.onAreaPicture = { if (it != null) model.aiActions.openArea(it) else model.aiActions.openAreaError() }
            model.selectAiArea = { page.selectArea { model.aiAreaSelecting.value = it } }
            model.cancelAiArea = page::cancelArea
            page.onEditorFold = { command, offset -> model.foldEditorCommand(command, offset) }
            page.onSearchCommand = { command, selected, offset ->
                when (command) {
                    "open" -> model.openNoteSearch(selected)
                    "next" -> model.findInNote(true, offset, selected)
                    "previous" -> model.findInNote(false, offset, selected)
                    "goto" -> model.openGotoLine()
                }
            }
            page.onDeskShortcut = onDeskShortcut
            model.pageToolAction = { action -> page.handleToolbarAction(action) }
            page.onToolbarAction = { action ->
                if (!page.handleToolbarAction(action)) {
                    when (action) {
                        "backup" -> model.performDesktopCommand("history")
                        "pdf-prev" -> model.goToPdfPage(model.pdfThumbPage.value - 1)
                        "pdf-next" -> model.goToPdfPage(model.pdfThumbPage.value + 1)
                        "study-timer-stop" -> model.stopStudyTimer()
                        "ink-convert" -> model.recognition.startConversion(selectionOnly = true)
                        "ink-solve" -> model.recognition.startSolver()
                        "ink-check" -> model.recognition.startCheck()
                        "tags", "search", "more", "pdf-search", "pdf-thumbs", "pdf-password" -> model.openEditorMenu(action)
                        else -> model.openEditorMenu(action)
                    }
                }
            }
            if (page.ink.backdropSource !== backdrop) page.ink.backdrop = backdrop
            if (page.ink.paperImages !== paperImages) page.ink.paperImages = paperImages
            page.onTool = {
                model.tool.value = it
                model.recordBugTool(it.name)
            }
            page.onSync = onSync
            page.configureSpelling(
                spellOn,
                spellWave,
                spellInk,
                spellPaper,
                spellingEpoch,
                { model.spellingAcceptedWords() },
                { model.reportSpellingLanguage(it) },
                { model.learnSpellingWord(it) },
                { model.ignoreSpellingWord(it) },
                spellOn && model.deskSettings.value["autocorrect"] != "off",
                { model.spellingDeclined(it) },
                { model.declineAutocorrectWord(it) },
            )
            page.configureNoteField(
                android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.normalizeAccent(model.deskSettings.value["accent"])),
            ) { spelling ->
                spelling.configure(
                    spellOn,
                    spellWave,
                    spellInk,
                    spellPaper,
                    spellingEpoch,
                    { model.spellingAcceptedWords() },
                    {},
                    { model.learnSpellingWord(it) },
                    { model.ignoreSpellingWord(it) },
                    spellOn && model.deskSettings.value["autocorrect"] != "off",
                    { model.spellingDeclined(it) },
                    { model.declineAutocorrectWord(it) },
                )
            }
            page.onPasteImage = { name, bytes, mime -> model.importBytes(name, bytes, pdf = false, mime = mime) }
            page.onFollowLink = { target, web, anchor -> openFollowedLink(page.context, model, target, web, anchor) }
            page.onStudyBlock = { kind, from, hash -> model.openStudyBlock(kind, from, hash) }
            page.onVisibleMarkdown = { previous, next -> model.updateVisibleMarkdown(previous, next, shown) }
            val pendingStamp = model.stampRequest.value
            if (!pendingStamp.isNullOrEmpty()) {
                model.consumeStamp()
                if (!page.insertStamp(pendingStamp)) model.message.value = ch.fasrv.fanotes.vault.STAMP_FAILED
            }
            page.onRememberCamera = { path, zoom, rotation, centreX, centreY, pageWidth, pageHeight, anchor ->
                model.rememberPaperCamera(path, zoom, rotation, centreX, centreY, pageWidth, pageHeight, anchor)
            }
            page.onRecallCamera = { model.recallPaperCamera(it) }
            page.onUndo = { model.undo() }
            page.onRedo = { model.redo() }
            page.onColor = { model.style.value = style.copy(color = it) }
            page.onWidth = { model.style.value = style.copy(baseWidth = it.toDouble()) }
            page.onPaper = { model.setPaper(it) }
            page.onBrush = {
                val brush = ch.fasrv.fanotes.ink.artBrush(it)
                model.style.value = style.copy(brush = brush.id, baseWidth = brush.defaultWidth, pressureEnabled = brush.pressure)
            }
            page.onEffect = {
                model.style.value = style.copy(colorEffect = it)
                model.updateDesk("ink-effect", it)
            }
            page.onToggleRail = onToggleRail
            page.onTextMode = { model.showText.value = it }
            page.onDeleteSelection = { model.deleteSelection() }
            page.onDuplicate = { model.duplicateSelection() }
            page.onClear = { model.clearInk() }
            val placing = model.placingSection.value
            if (wasPlacingSection[0] && !placing && page.ink.placingSection) {
                page.ink.onInkNotice(ch.fasrv.fanotes.ink.InkNotice("info", ch.fasrv.fanotes.ink.SECTION_PLACE_CANCELLED))
                page.ink.sectionGuideY = Float.NaN
                page.ink.invalidate()
            }
            wasPlacingSection[0] = placing
            page.ink.placingSection = placing
            page.ink.onSectionChrome = { model.setPlacingSection(it) }
            page.ink.onPlaceSection = { model.insertSection(it) }
            page.ink.onLinkChrome = { placing, selected -> model.reportLinkChrome(placing, selected) }
            if (placeLinkRequest != appliedPlaceLink) {
                appliedPlaceLink = placeLinkRequest
                page.ink.placingLink = model.linkPlacing.value
                page.ink.publishLinkChrome()
            }
            if (placeTextFieldRequest != appliedPlaceText) {
                appliedPlaceText = placeTextFieldRequest
                page.ink.armNoteText(model.textFieldPlacing.value)
            }
            if (worksheetTextRequest != appliedWorksheetText) {
                appliedWorksheetText = worksheetTextRequest
                page.ink.armWorksheetText(model.worksheetTextPlacing.value)
            }
            if (clearLink != appliedClear) {
                appliedClear = clearLink
                page.ink.placingLink = false
                page.ink.selectedLinkId = null
                page.ink.publishLinkChrome()
                page.ink.invalidate()
            }
            page.ink.onPlaceLink = { linkPage, x, y -> if (model.shows(shown)) model.placeNoteLink(linkPage, x, y, page.ink.noteLinkStyle) }
            if (page.ink.study.items != studyItems) page.ink.study.items = studyItems
            if (page.ink.study.openDialog != null) page.resumeStudyDialog()
            page.ink.study.onChange = { before, next -> model.commitStudy(before, next, shown) }
            page.studyCanUndo = studyHistory.canUndo
            page.studyCanRedo = studyHistory.canRedo
            page.onStudyUndo = { if (model.shows(shown)) model.undoStudy() }
            page.onStudyRedo = { if (model.shows(shown)) model.redoStudy() }
            page.onStudyCamera = { studyPictures.photograph(model.studyTargetHere(page.ink.study.visiblePage())) }
            page.onStudyCrop = { pageNumber, rect -> if (model.shows(shown)) model.cropStudyPdfRegion(pageNumber, rect) }
            page.syncCompare()
            page.onStudyImage = { studyPictures.pick(model.studyTargetHere(page.ink.study.visiblePage())) }
            page.ink.noteTextFields = noteFields
            page.ink.onPlaceTextField = { if (model.shows(shown)) model.storePlacedTextField(it) }
            page.ink.onTextFieldMessage = { model.message.value = it }
            page.ink.onEditTextField = { model.focusNoteTextField(it) }
            page.syncNoteTextField(noteFieldFocus)
            page.onNoteTextFieldText = { id, text -> model.updateNoteTextFieldText(id, text, shown) }
            page.onNoteTextFieldRemove = { if (model.shows(shown)) model.removeNoteTextField(it) }
            page.onNoteTextFieldMove = { id, point, sheetAspect -> if (model.shows(shown)) model.moveNoteTextField(id, point, sheetAspect) }
            page.onNoteTextFieldWidth = { id, width -> if (model.shows(shown)) model.widenNoteTextField(id, width) }
            page.onNoteTextFieldClosed = { model.focusNoteTextField(null) }
            page.onNoteTextFieldStyle = { id, size, setColor, color, bold -> if (model.shows(shown)) model.styleNoteTextField(id, size, setColor, color, bold) }
            page.ink.onToggleNoteTextTask = { id, line -> model.toggleNoteTextFieldTask(id, line) }
            page.ink.onOpenNoteTextLink = { link -> openFollowedLink(page.context, model, link.target, link.web, link.anchor) }
            page.ink.onToggleNoteTextFold = { id, at -> model.toggleNoteTextFieldFold(id, at) }
            page.ink.noteTextFontSize = model.noteTextFieldFontSize()
            val pdfPath = path?.takeIf { model.open.value?.kind == NoteKind.PDF && model.open.value?.path == it }
            page.ink.pdfText.setDocument(pdfPath, model.pdfTextPassword()) { pdfPath?.let(model::pdfBytesForText) }
            page.ink.pdfText.marks = if (pdfPath != null) pdfMarks else emptyList()
            val markPrefs = page.context.getSharedPreferences("pdf-marks", android.content.Context.MODE_PRIVATE)
            page.ink.pdfText.markColor = ch.fasrv.fanotes.desk.cleanMarkColor(markPrefs.getString("color", null)) ?: ch.fasrv.fanotes.desk.PDF_MARK_COLORS[0]
            page.ink.pdfText.onColorChosen = { markPrefs.edit().putString("color", it).apply() }
            page.ink.pdfText.onMark = { pageNumber, anchor, kind, color -> if (model.shows(shown)) model.markPdfText(pageNumber, anchor, kind, color) }
            page.ink.pdfText.onUnmark = { pageNumber, pageText, ranges -> if (model.shows(shown)) model.unmarkPdfText(pageNumber, pageText, ranges) }
            page.ink.pdfText.onNotice = { inkNotice = ch.fasrv.fanotes.ink.InkNotice("info", it) }
            page.ink.pdfText.onCopy = { copied ->
                val clipboard = page.context.getSystemService(ClipboardManager::class.java)
                clipboard?.setPrimaryClip(ClipData.newPlainText("PDF", copied))
            }
            page.ink.onOpenLink = { model.openPlacedNoteLink(it); model.showDestination("notes") }
            page.ink.onRemoveLink = { model.askRemoveNoteLink(it) }
            page.onRestyleLink = { id, linkStyle -> model.restylePlacedNoteLink(id, linkStyle) }
            page.ink.onToggleSection = { model.toggleInkSection(it) }
            page.ink.onEditBox = onEditBox
            page.onMath = onMath
            page.onTextHand = { model.openTextHand() }
            page.pdfNote = model.open.value?.kind == NoteKind.PDF
            page.studyTimerChip = timerChip
            page.onPdfKey = { action ->
                when (action) {
                    "next" -> model.goToPdfPage(model.pdfThumbPage.value + 1)
                    "previous" -> model.goToPdfPage(model.pdfThumbPage.value - 1)
                    "first" -> model.goToPdfPage(1)
                    "last" -> model.goToPdfPage(Int.MAX_VALUE)
                    "search" -> model.focusPdfSearch()
                }
            }
            page.onPdfPage = { model.notePdfPage(it) }
            page.ink.onPdfZoom = { zoom, zoomMode -> model.notePdfZoom(zoom, zoomMode) }
            page.ink.onSheetActive = { model.noteSheetAdjusted(it) }
            if (sheetReset != appliedSheetReset) {
                appliedSheetReset = sheetReset
                if (sheetReset > 0) page.ink.resetView()
            }
            val camera = pdfCamera
            if (camera != null && camera.first != appliedPdfCamera) {
                appliedPdfCamera = camera.first
                page.ink.applyPdfCamera(camera.second)
            }
            page.onSymbolSize = { model.setArtSymbolSize(it) }
            page.onSymbolRotation = { model.setArtSymbolRotation(it) }
            page.onSymbolOpacity = { model.setArtSymbolOpacity(it) }
            page.onSymbolCategory = { model.setArtSymbolCategory(it) }
            page.onSymbolPose = { model.canvasToken.value += 1 }
            page.ink.symbolSize = ch.fasrv.fanotes.ink.artSymbolSizeSetting(model.effectiveDesk()["symbol-size"])
            page.ink.symbolRotation = ch.fasrv.fanotes.ink.artSymbolRotationSetting(model.effectiveDesk()["symbol-rotation"])
            page.ink.symbolOpacity = ch.fasrv.fanotes.ink.artSymbolOpacitySetting(model.effectiveDesk()["symbol-opacity"])
            page.ink.symbolCategory = ch.fasrv.fanotes.ink.artSymbolCategorySetting(model.effectiveDesk()["symbol-category"])
            page.ink.linkMarks = links
            page.ink.worksheetBoxes = boxes
            page.ink.worksheetHighlights = highlights
            page.onWorksheetBoxText = { id, text -> model.updateWorksheetBox(id, text) }
            page.onWorksheetBoxRemove = { id ->
                model.removeWorksheetBox(id)
                onCloseBox()
            }
            page.onWorksheetBoxClosed = onCloseBox
            page.syncWorksheetField(editingBox)
            page.ink.pageFrames = pdfPageFrames(backdrop)
            val pen = ch.fasrv.fanotes.desk.penSettings(model.effectiveDesk())
            page.ink.accentColor = android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.normalizeAccent(model.effectiveDesk()["accent"]))
            page.refreshBoxChrome()
            page.ink.shapeSnapSensitivity = pen.shapeSnap
            page.ink.scribbleSensitivity = pen.scribble
            page.ink.strokeSmoothing = pen.smoothing.toFloat()
            page.ink.tabletButtons = model.effectiveDesk()["tablet-buttons"].orEmpty()
            page.ink.penOnly = ch.fasrv.fanotes.input.penOnlyEnabled(model.effectiveDesk()["pen-only"])
            page.ink.fingerTapGestures = ch.fasrv.fanotes.input.fingerTapGesturesEnabled(model.effectiveDesk()["finger-tap-gestures"])
            page.onPenOnlyToggle = { model.updateDesk("pen-only", ch.fasrv.fanotes.input.penOnlyToggledValue(model.effectiveDesk()["pen-only"])) }
            // Pen toolbar: position, tool memory (writing/drawing pen), quick menu by long press.
            page.onStyle = { model.style.value = it }
            page.onToolMemory = { model.updateDesk("tool-memory", it) }
            page.toolMemoryRaw = model.effectiveDesk()["tool-memory"]
            page.onBrushWidths = { model.updateDesk("brush-widths", it) }
            page.brushWidthsRaw = model.effectiveDesk()["brush-widths"]
            page.toolbarPosition = ch.fasrv.fanotes.desk.toolbarPosition(toolbarPositionRaw)
            page.toolbarFloatRaw = toolbarFloatRaw
            page.chromeHidden = focusOn
            page.setToolbarSlot(slotStart, slotEnd, slotRow)
            page.onToolbarPlaced = { placement ->
                val (position, float) = ch.fasrv.fanotes.desk.toolbarSettings(placement)
                model.updateDesk("toolbar-float", float)
                model.updateDesk("toolbar-position", position)
            }
            page.ink.quickMenuLongPress = ch.fasrv.fanotes.desk.penQuickHoldEnabled(model.effectiveDesk()["pen-quick-hold"])
            page.ink.accentSecondary = android.graphics.Color.parseColor(ch.fasrv.fanotes.desk.normalizeAccentSecondary(model.effectiveDesk()["accent-secondary"]))
            page.setWorkspace(model.effectiveDesk()["background"].orEmpty())
            page.ink.onPlaceHighlight = { worksheetId, mark -> model.addWorksheetHighlight(worksheetId, mark) }
            page.ink.onSheetImageMoved = { worksheetId, _, after -> model.placeWorksheetImage(worksheetId, after) }
            page.ink.onFingerTap = { tap ->
                when (tap) {
                    ch.fasrv.fanotes.input.FingerTapAction.UNDO -> if (model.canUndo) model.undo()
                    ch.fasrv.fanotes.input.FingerTapAction.REDO -> if (model.canRedo) model.redo()
                    ch.fasrv.fanotes.input.FingerTapAction.RESET_ZOOM -> page.ink.resetZoomGesture()
                    ch.fasrv.fanotes.input.FingerTapAction.NONE -> Unit
                }
            }
            page.ink.onPlaceBox = { worksheetId, pageNumber, x, y ->
                model.placeWorksheetBox(worksheetId, pageNumber, x, y, onEditBox)
                model.textFieldPlacing.value = false
                model.worksheetTextPlacing.value = false
            }
            page.ink.onRemoveHighlight = { model.removeWorksheetHighlight(it) }
            page.onFinger = { model.fingerDraws.value = it }
            page.apply(
                path = path ?: "",
                markdown = markdown,
                tool = tool,
                style = style,
                paper = paper,
                fingerDraws = finger,
                text = textMode,
                syncLabel = syncText,
                syncBusy = syncBusy,
                canUndo = model.canUndo,
                canRedo = model.canRedo,
                darkChrome = dark,
                theme = theme,
                systemDark = systemDark,
                folded = foldedHeadings,
                metrics = ch.fasrv.fanotes.desk.editorMetrics(model.effectiveDesk()),
            )
            if (taskToggleRequest != 0 && model.takeTaskToggle()) {
                if (!page.toggleTasks()) model.message.value = "Wechsle zur Tastatur, um Text einzufügen."
            }
            val jump = outlineJump
            if (jump != null) {
                page.revealLine(jump)
                model.consumeOutlineJump()
            }
            val goto = gotoLineInput
            if (goto != null) {
                if (!page.gotoLine(goto)) model.message.value = "Das ist keine Zeile."
                model.consumeGotoLine()
            }
            model.takeNoteSearchSelection()?.let { (start, end) -> page.revealSourceRange(start, end) }
            if (!marksSearchHit) page.clearSearchMark()
            val current = path ?: ""
            if (bound != current) {
                page.rememberCamera(bound)
                bound = current
                page.ink.tag = token
                page.ink.reload()
                page.restoreCamera(current, model.open.value?.kind == NoteKind.PDF)
            } else if (page.ink.tag != token) {
                page.ink.tag = token
                page.ink.refresh()
            }
            model.takeReveal(current)?.let { page.ink.revealY(it) }
        },
    )
    val clear = with(LocalDensity.current) { Modifier.padding(start = noticeSpot.left.toDp(), top = noticeSpot.top.toDp(), end = noticeSpot.right.toDp()) }
    InkNoticeBanner(inkNotice, { inkNotice = null }, clear.align(Alignment.TopCenter).widthIn(max = 720.dp))
    }
}

private fun syncDetail(state: ch.fasrv.fanotes.sync.SyncPublicState): String =
    ch.fasrv.fanotes.sync.syncChipText(state) { ui(it) }

@Composable
private fun InkNoticeBanner(notice: ch.fasrv.fanotes.ink.InkNotice?, onClose: () -> Unit, modifier: Modifier = Modifier) {
    val current = notice ?: return
    androidx.compose.runtime.LaunchedEffect(current) {
        val wait = ch.fasrv.fanotes.ink.inkNoticeAutoClearDelayMs(current) ?: return@LaunchedEffect
        delay(wait)
        onClose()
    }
    val shape = androidx.compose.foundation.shape.RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(8).dp)
    Row(
        modifier.padding(8.dp).background(MaterialTheme.colorScheme.surface, shape).border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
            .clip(shape).clickable(onClick = onClose).padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(ui(current.text), modifier = Modifier.weight(1f), fontSize = 13.sp)
        TextButton(onClick = onClose) { Text(ui("Schließen")) }
    }
}

@Composable
private fun SyncDialog(model: FaNotesViewModel, onDismiss: () -> Unit) {
    var register by remember { mutableStateOf(false) }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val scrim = remember { MutableInteractionSource() }
        val card = remember { MutableInteractionSource() }
        val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(12).dp)
        val strong = MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.PREVIEW_BORDER_STRONG_ALPHA)
        Box(
            Modifier.fillMaxSize().background(Color(ch.fasrv.fanotes.desk.PALETTE_SCRIM)).clickable(interactionSource = scrim, indication = null, onClick = onDismiss).imePadding(),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier.widthIn(max = 560.dp).fillMaxWidth(0.92f).heightIn(max = 640.dp).clickable(interactionSource = card, indication = null, onClick = {}).clip(shape).border(1.dp, strong, shape).background(LocalStatusInk.current.panelStrong).verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(if (register) ch.fasrv.fanotes.sync.SYNC_ACCOUNT_REGISTER else ch.fasrv.fanotes.sync.SYNC_ACCOUNT_LOGIN, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                    SyncModeSwitch(register) { register = it }
                }
                SyncSignInFields(model, register)
            }
        }
    }
}

@Composable
private fun WorksheetImportDialog(
    noteTitle: String?,
    onCurrent: () -> Unit,
    onNew: () -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val scrim = remember { MutableInteractionSource() }
        val card = remember { MutableInteractionSource() }
        val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SHEET_IMPORT_RADIUS_DP).dp)
        val strong = MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.PREVIEW_BORDER_STRONG_ALPHA)
        val rule = MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)
        val ink = LocalStatusInk.current
        val screen = LocalConfiguration.current
        val shadow = ch.fasrv.fanotes.desk.sheetImportShadow(MaterialTheme.colorScheme.background.luminance() < 0.5f)
        val accent = Color(ch.fasrv.fanotes.desk.noteTabAccentArgb(MaterialTheme.colorScheme.background.luminance() < 0.5f))
        val stacked = ch.fasrv.fanotes.desk.sheetImportColumns(screen.screenWidthDp) == 1
        Box(
            Modifier
                .fillMaxSize()
                .background(Color(ch.fasrv.fanotes.desk.PALETTE_SCRIM))
                .clickable(interactionSource = scrim, indication = null, onClick = onDismiss),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .fillMaxWidth(ch.fasrv.fanotes.desk.SHEET_IMPORT_WIDTH_FRACTION)
                    .widthIn(max = ch.fasrv.fanotes.desk.SHEET_IMPORT_MAX_DP.dp)
                    .clickable(interactionSource = card, indication = null, onClick = {})
                    .shadow(
                        elevation = shadow.yDp.dp,
                        shape = shape,
                        ambientColor = Color.Black.copy(alpha = shadow.alpha),
                        spotColor = Color.Black.copy(alpha = shadow.alpha),
                    )
                    .clip(shape)
                    .border(1.dp, strong, shape)
                    .background(MaterialTheme.colorScheme.surface),
            ) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .height(ch.fasrv.fanotes.desk.SHEET_IMPORT_HEADER_DP.dp)
                        .background(MaterialTheme.colorScheme.background)
                        .padding(horizontal = ch.fasrv.fanotes.desk.SHEET_IMPORT_HEADER_PAD_DP.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SHEET_IMPORT_HEADER_GAP_DP.dp),
                ) {
                    Box(
                        Modifier
                            .size(ch.fasrv.fanotes.desk.SHEET_IMPORT_MARK_DP.dp)
                            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SHEET_IMPORT_MARK_RADIUS_DP).dp))
                            .background(MaterialTheme.colorScheme.onSurface),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Filled.FileUpload,
                            contentDescription = null,
                            modifier = Modifier.size(ch.fasrv.fanotes.desk.SHEET_IMPORT_MARK_ICON_DP.dp),
                            tint = MaterialTheme.colorScheme.background,
                        )
                    }
                    Column(Modifier.weight(1f)) {
                        Text(
                            upperUi(ch.fasrv.fanotes.desk.SHEET_IMPORT_EYEBROW),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.09.em,
                            color = accent,
                        )
                        Text(
                            ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_TITLE),
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                    Box(
                        Modifier
                            .size(ch.fasrv.fanotes.desk.SHEET_IMPORT_CLOSE_DP.dp)
                            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SHEET_IMPORT_CLOSE_RADIUS_DP).dp))
                            .clickable(onClick = onDismiss),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Filled.Close,
                            contentDescription = ui("Schließen"),
                            modifier = Modifier.size(ch.fasrv.fanotes.desk.SHEET_IMPORT_CLOSE_ICON_DP.dp),
                            tint = ink.muted,
                        )
                    }
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(rule))
                Text(
                    ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_BODY),
                    fontSize = 12.sp,
                    lineHeight = 19.sp,
                    color = ink.muted,
                    modifier = Modifier.padding(
                        start = ch.fasrv.fanotes.desk.SHEET_IMPORT_BODY_PAD_X_DP.dp,
                        end = ch.fasrv.fanotes.desk.SHEET_IMPORT_BODY_PAD_X_DP.dp,
                        top = ch.fasrv.fanotes.desk.SHEET_IMPORT_BODY_PAD_TOP_DP.dp,
                        bottom = ch.fasrv.fanotes.desk.SHEET_IMPORT_BODY_PAD_BOTTOM_DP.dp,
                    ),
                )
                Column(
                    Modifier.padding(
                        start = ch.fasrv.fanotes.desk.SHEET_IMPORT_BODY_PAD_X_DP.dp,
                        end = ch.fasrv.fanotes.desk.SHEET_IMPORT_BODY_PAD_X_DP.dp,
                        top = 4.dp,
                        bottom = 20.dp,
                    ),
                    verticalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SHEET_IMPORT_OPTION_GAP_DP.dp),
                ) {
                    if (stacked) {
                        SheetImportChoice(Icons.Filled.FileCopy, ch.fasrv.fanotes.desk.SHEET_IMPORT_CURRENT, noteTitle ?: ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_NONE), noteTitle != null, onCurrent)
                        SheetImportChoice(Icons.AutoMirrored.Filled.NoteAdd, ch.fasrv.fanotes.desk.SHEET_IMPORT_NEW, ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_NEW_DETAIL), true, onNew)
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SHEET_IMPORT_OPTION_GAP_DP.dp)) {
                            SheetImportChoice(Icons.Filled.FileCopy, ch.fasrv.fanotes.desk.SHEET_IMPORT_CURRENT, noteTitle ?: ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_NONE), noteTitle != null, onCurrent, Modifier.weight(1f))
                            SheetImportChoice(Icons.AutoMirrored.Filled.NoteAdd, ch.fasrv.fanotes.desk.SHEET_IMPORT_NEW, ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_NEW_DETAIL), true, onNew, Modifier.weight(1f))
                        }
                    }
                    SheetImportChoice(
                        Icons.AutoMirrored.Filled.MenuBook,
                        ch.fasrv.fanotes.desk.SHEET_IMPORT_ONENOTE,
                        ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_ONENOTE_DETAIL),
                        enabled = false,
                        onClick = {},
                        wide = true,
                    )
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(rule))
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = ch.fasrv.fanotes.desk.SHEET_IMPORT_FOOTER_DP.dp)
                        .padding(horizontal = ch.fasrv.fanotes.desk.SHEET_IMPORT_FOOTER_PAD_X_DP.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(
                        ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_FORMATS),
                        fontSize = 12.sp,
                        color = ink.muted,
                        modifier = Modifier.weight(1f),
                    )
                    val buttonShape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SHEET_IMPORT_BUTTON_RADIUS_DP).dp)
                    Box(
                        Modifier
                            .height(ch.fasrv.fanotes.desk.SHEET_IMPORT_BUTTON_DP.dp)
                            .clip(buttonShape)
                            .background(ink.panelStrong)
                            .border(1.dp, strong, buttonShape)
                            .clickable(onClick = onDismiss)
                            .padding(horizontal = ch.fasrv.fanotes.desk.SHEET_IMPORT_BUTTON_PAD_DP.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            ui(ch.fasrv.fanotes.desk.SHEET_IMPORT_CANCEL),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            color = ink.soft,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SheetImportChoice(
    icon: ImageVector,
    title: String,
    detail: String,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    wide: Boolean = false,
) {
    val interaction = remember { MutableInteractionSource() }
    val hovered by interaction.collectIsHoveredAsState()
    val hot = enabled && hovered
    val accent = Color(ch.fasrv.fanotes.desk.noteTabAccentArgb(MaterialTheme.colorScheme.background.luminance() < 0.5f))
    val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SHEET_IMPORT_OPTION_RADIUS_DP).dp)
    val border = if (hot) MaterialTheme.colorScheme.primary.copy(alpha = ch.fasrv.fanotes.desk.SHEET_IMPORT_HOVER_BORDER) else MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)
    val fill = if (hot) LocalStatusInk.current.panelActive else MaterialTheme.colorScheme.surface
    val frame = modifier
        .fillMaxWidth()
        .heightIn(min = (if (wide) ch.fasrv.fanotes.desk.SHEET_IMPORT_ONENOTE_MIN_DP else ch.fasrv.fanotes.desk.SHEET_IMPORT_OPTION_MIN_DP).dp)
        .alpha(if (enabled) 1f else ch.fasrv.fanotes.desk.SHEET_IMPORT_DISABLED_ALPHA)
        .clip(shape)
        .border(1.dp, border, shape)
        .background(fill)
        .hoverable(interaction)
        .clickable(interactionSource = interaction, indication = null, enabled = enabled, onClick = onClick)
        .padding(ch.fasrv.fanotes.desk.SHEET_IMPORT_OPTION_PAD_DP.dp)
    val glyph = @Composable {
        Box(
            Modifier
                .size(ch.fasrv.fanotes.desk.SHEET_IMPORT_OPTION_ICON_DP.dp)
                .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.SHEET_IMPORT_OPTION_ICON_RADIUS_DP).dp))
                .background(MaterialTheme.colorScheme.primary.copy(alpha = ch.fasrv.fanotes.desk.SHEET_IMPORT_GLYPH_ALPHA)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(ch.fasrv.fanotes.desk.SHEET_IMPORT_OPTION_ICON_SIZE_DP.dp), tint = accent)
        }
    }
    val copy = @Composable {
        Text(ui(title), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurface)
        Text(detail, fontSize = 12.sp, color = LocalStatusInk.current.muted, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
    }
    if (wide) {
        Row(frame, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.SHEET_IMPORT_ONENOTE_GAP_DP.dp)) {
            glyph()
            Column(Modifier.weight(1f)) { copy() }
        }
    } else {
        Column(frame) {
            Box(Modifier.padding(bottom = 11.dp)) { glyph() }
            copy()
        }
    }
}

@Composable
private fun GotoLineDialog(onDone: (String?) -> Unit) {
    var value by remember { mutableStateOf("") }
    PromptCard("Gehe zu Zeile", onDismiss = { onDone(null) }, confirmLabel = ch.fasrv.fanotes.desk.PROMPT_GO, confirmEnabled = value.isNotBlank(), onConfirm = { onDone(value) }) {
        PromptField(value, { value = it }, ch.fasrv.fanotes.desk.GOTO_PLACEHOLDER, onDone = { if (value.isNotBlank()) onDone(value) })
    }
}

@Composable
private fun NameDialog(
    title: String,
    placeholder: String,
    initial: String = "",
    confirm: String = "Erstellen",
    onDone: (String?) -> Unit,
) {
    var name by remember(initial) { mutableStateOf(initial) }
    PromptCard(title, onDismiss = { onDone(null) }, confirmLabel = confirm, confirmEnabled = name.isNotBlank(), onConfirm = { onDone(name) }) {
        PromptField(name, { name = it }, placeholder, onDone = { if (name.isNotBlank()) onDone(name) })
    }
}

@Composable
private fun TrashDialog(
    items: List<ch.fasrv.fanotes.vault.TrashItem>,
    onRestore: (String) -> Unit,
    onPurge: (String) -> Unit,
    onEmpty: () -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val scrim = remember { MutableInteractionSource() }
        val card = remember { MutableInteractionSource() }
        val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.PROMPT_RADIUS_DP).dp)
        val screen = LocalConfiguration.current
        val shadow = ch.fasrv.fanotes.desk.calEditorShadow(MaterialTheme.colorScheme.background.luminance() < 0.5f)
        val rule = MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)
        Box(
            Modifier.fillMaxSize().background(Color(ch.fasrv.fanotes.desk.PALETTE_SCRIM)).clickable(interactionSource = scrim, indication = null, onClick = onDismiss).imePadding(),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .padding(ch.fasrv.fanotes.desk.PROMPT_INSET_DP.dp)
                    .width(ch.fasrv.fanotes.desk.promptWidthDp(screen.screenWidthDp).dp)
                    .clickable(interactionSource = card, indication = null, onClick = {})
                    .shadow(shadow.yDp.dp, shape, ambientColor = Color.Black.copy(alpha = shadow.alpha), spotColor = Color.Black.copy(alpha = shadow.alpha))
                    .clip(shape)
                    .border(1.dp, rule, shape)
                    .background(LocalStatusInk.current.panelStrong)
                    .padding(ch.fasrv.fanotes.desk.PROMPT_PAD_DP.dp),
                verticalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.PROMPT_GAP_DP.dp),
            ) {
                Text(ui("Papierkorb"), fontSize = ch.fasrv.fanotes.desk.PROMPT_TITLE_SP.sp, fontWeight = FontWeight(650), letterSpacing = (-0.02).em)
                Text(
                    ui("Gelöschte Notizen bleiben auf diesem Tablet. Andere Geräte sehen sie nicht."),
                    fontSize = 12.sp,
                    color = LocalStatusInk.current.muted,
                    lineHeight = 17.sp,
                )
                if (items.isEmpty()) {
                    Text(ui("Der Papierkorb ist leer."), fontSize = 14.sp, color = LocalStatusInk.current.soft)
                } else {
                    Column(
                        Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items.forEach { item ->
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(item.name, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    ui("${if (item.folder) "Ordner" else "Notiz"} · ${item.path}"),
                                    fontSize = 12.sp,
                                    color = LocalStatusInk.current.muted,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(trashWhen(item.deletedAt), fontSize = 12.sp, color = LocalStatusInk.current.muted)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    TextButton(onClick = { onRestore(item.id) }) { Text(ui("Wiederherstellen")) }
                                    TextButton(onClick = { onPurge(item.id) }) { Text(ui("Endgültig löschen")) }
                                }
                            }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    if (items.isNotEmpty()) PromptButton("Papierkorb leeren", primary = false, onClick = onEmpty)
                    PromptButton(ui("Schließen"), primary = true, onClick = onDismiss)
                }
            }
        }
    }
}

internal fun trashWhen(iso: String): String {
    val instant = runCatching { java.time.Instant.parse(iso) }.getOrNull() ?: return iso
    val local = instant.atZone(java.time.ZoneId.systemDefault())
    return "%02d.%02d.%04d %02d:%02d".format(local.dayOfMonth, local.monthValue, local.year, local.hour, local.minute)
}

private fun android.content.Context.findActivity(): android.app.Activity? {
    var current = this
    while (current is android.content.ContextWrapper) {
        if (current is android.app.Activity) return current
        current = current.baseContext
    }
    return null
}

@Composable
private fun PromptCard(
    title: String,
    onDismiss: () -> Unit,
    confirmLabel: String?,
    onConfirm: () -> Unit,
    confirmEnabled: Boolean = true,
    dismissLabel: String = ch.fasrv.fanotes.desk.PROMPT_CANCEL,
    content: @Composable () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val scrim = remember { MutableInteractionSource() }
        val card = remember { MutableInteractionSource() }
        val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.PROMPT_RADIUS_DP).dp)
        val screen = LocalConfiguration.current
        val shadow = ch.fasrv.fanotes.desk.calEditorShadow(MaterialTheme.colorScheme.background.luminance() < 0.5f)
        val rule = MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)
        Box(
            Modifier.fillMaxSize().background(Color(ch.fasrv.fanotes.desk.PALETTE_SCRIM)).clickable(interactionSource = scrim, indication = null, onClick = onDismiss).imePadding(),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .padding(ch.fasrv.fanotes.desk.PROMPT_INSET_DP.dp)
                    .width(ch.fasrv.fanotes.desk.promptWidthDp(screen.screenWidthDp).dp)
                    .clickable(interactionSource = card, indication = null, onClick = {})
                    .shadow(shadow.yDp.dp, shape, ambientColor = Color.Black.copy(alpha = shadow.alpha), spotColor = Color.Black.copy(alpha = shadow.alpha))
                    .clip(shape)
                    .border(1.dp, rule, shape)
                    .background(LocalStatusInk.current.panelStrong)
                    .padding(ch.fasrv.fanotes.desk.PROMPT_PAD_DP.dp),
                verticalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.PROMPT_GAP_DP.dp),
            ) {
                Text(ui(title), fontSize = ch.fasrv.fanotes.desk.PROMPT_TITLE_SP.sp, fontWeight = FontWeight(650), letterSpacing = (-0.02).em)
                // Many folders: the list scrolls, the buttons stay.
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(ch.fasrv.fanotes.desk.PROMPT_GAP_DP.dp)) { content() }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    PromptButton(dismissLabel, primary = false, onClick = onDismiss)
                    if (confirmLabel != null) PromptButton(confirmLabel, primary = true, enabled = confirmEnabled, onClick = onConfirm)
                }
            }
        }
    }
}

@Composable
private fun PromptField(
    value: String,
    onChange: (String) -> Unit,
    placeholder: String,
    onDone: () -> Unit,
    singleLine: Boolean = true,
    minHeightDp: Int = 0,
    radiusDp: Int = ch.fasrv.fanotes.desk.PROMPT_FIELD_RADIUS_DP,
) {
    val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(radiusDp).dp)
    val strong = MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.PREVIEW_BORDER_STRONG_ALPHA)
    BasicTextField(
        value = value,
        onValueChange = onChange,
        singleLine = singleLine,
        textStyle = TextStyle(color = MaterialTheme.colorScheme.onSurface, fontSize = 16.sp, lineHeight = 22.sp),
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        keyboardOptions = KeyboardOptions(imeAction = if (singleLine) ImeAction.Done else ImeAction.Default),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        modifier = Modifier.fillMaxWidth().heightIn(min = minHeightDp.dp),
        decorationBox = { inner ->
            Box(
                Modifier.fillMaxWidth().heightIn(min = minHeightDp.dp).border(1.dp, strong, shape).clip(shape).background(MaterialTheme.colorScheme.background).padding(horizontal = ch.fasrv.fanotes.desk.PROMPT_FIELD_PAD_X_DP.dp, vertical = ch.fasrv.fanotes.desk.PROMPT_FIELD_PAD_Y_DP.dp),
            ) {
                if (value.isEmpty()) Text(ui(placeholder), fontSize = 16.sp, color = LocalStatusInk.current.muted)
                inner()
            }
        },
    )
}

@Composable
private fun PromptChoice(label: String, verbatim: Boolean = false, onClick: () -> Unit) {
    val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.PROMPT_ROW_RADIUS_DP).dp)
    val rule = MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.SEARCH_RULE_ALPHA)
    Box(
        Modifier.fillMaxWidth().heightIn(min = ch.fasrv.fanotes.desk.PROMPT_ROW_DP.dp).clip(shape).border(1.dp, rule, shape).clickable(onClick = onClick).padding(horizontal = 10.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(if (verbatim) label else ui(label), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
internal fun PromptButton(label: String, primary: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(ch.fasrv.fanotes.desk.PROMPT_BUTTON_RADIUS_DP).dp)
    val fill = if (primary) MaterialTheme.colorScheme.onSurface else LocalStatusInk.current.panelStrong
    val ink = if (primary) MaterialTheme.colorScheme.background else LocalStatusInk.current.soft
    val border = if (primary) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = ch.fasrv.fanotes.desk.PREVIEW_BORDER_STRONG_ALPHA)
    Box(
        Modifier.height(textDp(ch.fasrv.fanotes.desk.PROMPT_BUTTON_DP)).alpha(if (enabled) 1f else 0.45f).clip(shape).background(fill).border(1.dp, border, shape).clickable(enabled = enabled, onClick = onClick).padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(ui(label), fontSize = 12.sp, fontWeight = FontWeight.Medium, color = ink)
    }
}

