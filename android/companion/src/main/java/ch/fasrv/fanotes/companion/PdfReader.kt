package ch.fasrv.fanotes.companion

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.PictureAsPdf
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.desk.pdfNeedsPassword
import ch.fasrv.fanotes.desk.pdfPasswordSupported
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.renderedAspect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

/** Most pages the reader lists; later pages of a longer document are left out. */
const val PDF_READER_PAGE_CAP = 2000

/** Largest file whose page turns are read; a larger one is shown as PdfRenderer draws it. */
private const val PDF_TURN_SCAN_LIMIT = 128L * 1024 * 1024

/**
 * How the reader lays out a PDF note: [aspects] and [turns] show every page as the note's ink frame does (see
 * ch.fasrv.fanotes.ink.PdfInkFrame), and [inkPages] place the ink on them (null without ink).
 */
class PdfReaderLayout(
    val aspects: List<Float>,
    val turns: List<Int>,
    val inkPages: List<ch.fasrv.fanotes.ink.PdfInkPage>?,
    /** The page boxes text boxes are placed on (the editor's layout, see ch.fasrv.fanotes.ink.preparePdfInkEdit); null while sizes are estimates. */
    val textPages: List<ch.fasrv.fanotes.ink.PdfInkPage>? = null,
    val textBorder: Double = ch.fasrv.fanotes.ink.DESKTOP_PDF_PAGE_BORDER,
)

/** The page boxes the editor writes text boxes on, for the pages of [source] (sizes complete). */
fun pdfReaderTextPages(source: PdfPageSource, ink: InkDocument?, payload: ch.fasrv.fanotes.json.JsonValue.Obj?): Pair<List<ch.fasrv.fanotes.ink.PdfInkPage>, Double> {
    val rendered = source.aspects.mapIndexed { index, aspect ->
        ch.fasrv.fanotes.ink.PdfRenderedPage(1.0, aspect.toDouble(), ch.fasrv.fanotes.desk.normalizePdfTurn(source.turns.getOrElse(index) { 0 }))
    }
    val document = ink ?: ch.fasrv.fanotes.ink.newInkDocument("", "blank", "")
    val setup = ch.fasrv.fanotes.ink.preparePdfInkEdit(document, payload, rendered)
    return setup.pages to setup.border
}

/**
 * The frame comes from the note's payload (`pdfFrame`, else legacy when it holds ink, text boxes or annotations),
 * as on the desktop. Ink an older tablet build wrote in its own frame is read in that frame, on the pages as that
 * build showed them.
 */
fun pdfReaderLayout(source: PdfPageSource, ink: InkDocument?, payload: ch.fasrv.fanotes.json.JsonValue.Obj?): PdfReaderLayout {
    val rendered = source.aspects.mapIndexed { index, aspect ->
        ch.fasrv.fanotes.ink.PdfRenderedPage(1.0, aspect.toDouble(), ch.fasrv.fanotes.desk.normalizePdfTurn(source.turns.getOrElse(index) { 0 }))
    }
    val document = ink?.takeIf { it.strokes.isNotEmpty() }
    val frame = when {
        payload != null -> ch.fasrv.fanotes.ink.resolvePdfInkFrame(payload)
        document != null -> ch.fasrv.fanotes.ink.PdfInkFrame.LEGACY
        else -> ch.fasrv.fanotes.ink.PdfInkFrame.PAGE
    }
    if (document != null && ch.fasrv.fanotes.ink.isLegacyTabletPdfInk(document, rendered.map { it.renderedAspect() })) {
        return PdfReaderLayout(source.aspects, List(source.aspects.size) { 0 }, ch.fasrv.fanotes.ink.legacyTabletPdfInkPages(document.sourceHeight, rendered.map { it.renderedAspect() }))
    }
    val aspects = ch.fasrv.fanotes.ink.pdfFrameAspects(rendered, frame)
    return PdfReaderLayout(
        aspects.map { it.toFloat() },
        rendered.map { ch.fasrv.fanotes.ink.pdfFrameBitmapTurn(it, frame) },
        document?.let { ch.fasrv.fanotes.ink.pdfNoteInkPages(it, aspects) },
    )
}

/** One rendered page. [matches] is how many spots of the search words were marked, or -1 when none could be looked for. */
class PdfPageRender(val bitmap: Bitmap, val matches: Int = -1)

/** Where the reader gets its pages from. The device implementation wraps a [PdfRenderer]; tests inject synthetic bitmaps. */
interface PdfPageSource {
    /** Names the document in the page cache. */
    val id: String
    /** Height over width of every page. */
    val aspects: List<Float>
    /** Renders page [index] at [widthPx] and marks [words] when the text layer is available. May throw; never recycles. */
    suspend fun render(index: Int, widthPx: Int, words: List<String>, mark: Int): PdfPageRender
    /** Each page's own /Rotate (clockwise degrees); empty when unknown, which counts as no turn. */
    val turns: List<Int> get() = emptyList()

    /**
     * False while some page sizes in [aspects] are still estimates (a long document opens before every page was
     * measured, see [LazyPageSizes]). Ink is placed only on a complete layout.
     */
    val aspectsComplete: Boolean get() = true

    /** Measures the pages not measured yet, calling [onBatch] after each batch (and once the turns are read). */
    suspend fun loadAllAspects(onBatch: () -> Unit) {}

    /**
     * Renders page [index] turned by [turn] degrees (clockwise) after drawing, [widthPx] wide once turned: how the
     * desktop shows a page in a note whose ink is in the legacy frame (the page without its own /Rotate).
     */
    suspend fun renderTurned(index: Int, widthPx: Int, words: List<String>, mark: Int, turn: Int): PdfPageRender {
        if (turn % 360 == 0) return render(index, widthPx, words, mark)
        val aspect = aspects.getOrElse(index) { 1.414f }
        // The page as drawn is [aspect] tall per width; after a quarter turn its height is the target width.
        val drawWidth = if (turn % 180 != 0) kotlin.math.ceil(widthPx / aspect.coerceAtLeast(0.01f)).toInt().coerceAtLeast(1) else widthPx
        val drawn = render(index, drawWidth, words, mark)
        val matrix = android.graphics.Matrix().apply { postRotate(turn.toFloat()) }
        val turned = Bitmap.createBitmap(drawn.bitmap, 0, 0, drawn.bitmap.width, drawn.bitmap.height, matrix, true)
        if (turned !== drawn.bitmap) PdfBitmapPool.offer(drawn.bitmap)
        return PdfPageRender(turned, drawn.matches)
    }
}

sealed interface PdfOpenResult {
    class Ready(val source: PdfPageSource) : PdfOpenResult
    /** The file needs a password; [rejected] is true when one was given and did not fit. */
    class Locked(val rejected: Boolean) : PdfOpenResult
    class Failed(val outOfMemory: Boolean = false) : PdfOpenResult
}

/** Rectangles of [words] on [page], in page points. Needs the text API of Android 15 / extension 13. */
@androidx.annotation.RequiresExtension(extension = android.os.Build.VERSION_CODES.R, version = 13)
private fun pdfMatchRects(page: PdfRenderer.Page, words: List<String>): List<android.graphics.RectF> =
    words.flatMap { word -> runCatching { page.searchText(word).flatMap { it.bounds } }.getOrDefault(emptyList()) }

/**
 * One [PdfRenderer] for the open file. The renderer allows a single open page at a time, so every access
 * (page sizes at open, every render, the close) goes through [lock].
 */
private class RendererPageSource(
    override val id: String,
    private val descriptor: ParcelFileDescriptor,
    private val renderer: PdfRenderer,
    private val sizes: LazyPageSizes,
    turns: List<Int>,
    /** The file, when its page turns are still to be read in [loadAllAspects]. */
    private val turnFile: File?,
) : PdfPageSource, AutoCloseable {
    private val lock = Mutex()
    private var closed = false
    @Volatile private var knownTurns: List<Int> = turns

    override val aspects: List<Float> get() = sizes.aspects
    override val turns: List<Int> get() = knownTurns
    override val aspectsComplete: Boolean get() = sizes.complete && turnFile == null || sizes.complete && turnsRead
    @Volatile private var turnsRead = false

    override suspend fun loadAllAspects(onBatch: () -> Unit) {
        sizes.loadAll(onBatch) { index -> withContext(Dispatchers.IO) { lock.withLock {
            if (closed) throw CancellationException("The document was closed")
            renderer.openPage(index).use { page -> page.height.toFloat() / page.width.coerceAtLeast(1) }
        } } }
        val file = turnFile
        if (file != null && !turnsRead) {
            knownTurns = withContext(Dispatchers.IO) {
                ch.fasrv.fanotes.desk.pdfPageTurns(file.readBytes())?.takeIf { it.size == renderer.pageCount }?.take(sizes.count)
            }.orEmpty()
            turnsRead = true
            onBatch()
        }
    }

    override suspend fun render(index: Int, widthPx: Int, words: List<String>, mark: Int): PdfPageRender = withContext(Dispatchers.IO) {
        lock.withLock {
            if (closed) throw CancellationException("The document was closed")
            // A page scrolled away while it waited for the renderer is not drawn at all.
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            renderer.openPage(index).use { page ->
                sizes.learn(index, page.height.toFloat() / page.width.coerceAtLeast(1))
                val width = widthPx.coerceAtLeast(1)
                val height = (width.toLong() * page.height / page.width.coerceAtLeast(1)).toInt().coerceAtLeast(1)
                val image = PdfBitmapPool.obtain(width, height) ?: Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                image.eraseColor(android.graphics.Color.WHITE)
                page.render(image, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                var found = -1
                if (words.isNotEmpty() && pdfTextLayerAvailable()) {
                    val rects = pdfMatchRects(page, words)
                    found = rects.size
                    val scale = width.toFloat() / page.width
                    val canvas = android.graphics.Canvas(image)
                    val paint = android.graphics.Paint().apply { color = mark }
                    rects.forEach { r -> canvas.drawRect(r.left * scale, r.top * scale, r.right * scale, r.bottom * scale, paint) }
                }
                PdfPageRender(image, found)
            }
        }
    }

    /** Closes once the page being rendered is done. Never blocks the caller. */
    override fun close() {
        CoroutineScope(Dispatchers.IO).launch {
            lock.withLock {
                if (closed) return@withLock
                closed = true
                runCatching { renderer.close() }
                runCatching { descriptor.close() }
            }
        }
    }
}

/** How [PdfReader] opens a file. Tests replace it with synthetic pages, since [PdfRenderer] does not run on the JVM. */
val LocalPdfOpener = staticCompositionLocalOf<suspend (File, String) -> PdfOpenResult> { { file, password -> openPdfPageSource(file, password) } }

/** Opens [file] on the IO dispatcher. Every failure except cancellation comes back as a result, never as a crash. */
suspend fun openPdfPageSource(file: File, password: String = ""): PdfOpenResult = withContext(Dispatchers.IO) {
    var descriptor: ParcelFileDescriptor? = null
    var renderer: PdfRenderer? = null
    try {
        descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        renderer = if (password.isNotEmpty() && pdfPasswordSupported(android.os.Build.VERSION.SDK_INT)) {
            PdfRenderer(descriptor, android.graphics.pdf.LoadParams.Builder().setPassword(password).build())
        } else {
            PdfRenderer(descriptor)
        }
        val count = renderer.pageCount.coerceAtMost(PDF_READER_PAGE_CAP)
        if (count <= 0) throw IllegalStateException("The document has no pages")
        val pdf = renderer
        // A short document is measured whole, as always; a long one only its first page, the rest in the background.
        val eager = count <= PDF_EAGER_SIZE_PAGES
        val sizes = LazyPageSizes(count, if (eager) count else 1) { index -> pdf.openPage(index).use { page -> page.height.toFloat() / page.width.coerceAtLeast(1) } }
        val id = "${file.path}:${file.lastModified()}:${file.length()}"
        // PdfRenderer draws turned pages turned but never says by how much; the file does (see pdfPageTurns).
        val scanTurns = file.length() in 1..PDF_TURN_SCAN_LIMIT
        val turns = if (scanTurns && eager) {
            ch.fasrv.fanotes.desk.pdfPageTurns(file.readBytes())?.takeIf { it.size == renderer.pageCount }?.take(count)
        } else null
        PdfOpenResult.Ready(RendererPageSource(id, descriptor, renderer, sizes, turns.orEmpty(), if (scanTurns && !eager) file else null))
    } catch (cancelled: CancellationException) {
        runCatching { renderer?.close() }; runCatching { descriptor?.close() }
        throw cancelled
    } catch (failure: Throwable) {
        runCatching { renderer?.close() }; runCatching { descriptor?.close() }
        when {
            failure is OutOfMemoryError -> PdfOpenResult.Failed(outOfMemory = true)
            pdfNeedsPassword(failure.javaClass.simpleName, failure.message.orEmpty()) -> PdfOpenResult.Locked(rejected = password.isNotEmpty())
            else -> PdfOpenResult.Failed()
        }
    }
}

/**
 * Rendered pages, bounded by their size in bytes: an eighth of the app's actual heap ([Runtime.maxMemory]), at least
 * 8 MB. An evicted bitmap goes to [PdfBitmapPool], which reuses it once no page view shows it any more.
 */
object PdfPageCache {
    val budgetBytes: Int = (Runtime.getRuntime().maxMemory() / 8).coerceIn(8L * 1024 * 1024, Int.MAX_VALUE.toLong()).toInt()
    private val cache = object : LruCache<String, Bitmap>(budgetBytes) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount.coerceAtLeast(1)
        override fun entryRemoved(evicted: Boolean, key: String, oldValue: Bitmap, newValue: Bitmap?) {
            if (oldValue !== newValue) PdfBitmapPool.evicted(oldValue)
        }
    }
    fun get(key: String): Bitmap? = cache.get(key)
    fun put(key: String, bitmap: Bitmap) { cache.put(key, bitmap) }
    fun contains(key: String): Boolean = cache.get(key) != null
    fun clear() = cache.evictAll()
    /** Bytes the cached pages hold (tests and diagnostics). */
    val heldBytes: Int get() = cache.size()
}

/**
 * Page bitmaps no longer cached and no longer shown, kept for the next page render (reconfigured to its size). A
 * bitmap a page view still shows is never reused or recycled; it comes here when that view lets go of it.
 */
object PdfBitmapPool {
    private val lock = Any()
    private val shown = java.util.IdentityHashMap<Bitmap, Int>()
    private val evictedWhileShown = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<Bitmap, Boolean>())
    private val free = ArrayDeque<Bitmap>()
    private var freeBytes = 0L
    private val capBytes: Long get() = (Runtime.getRuntime().maxMemory() / 32).coerceIn(4L * 1024 * 1024, 48L * 1024 * 1024)

    /** Counts reused bitmaps (tests and diagnostics). */
    @Volatile var reused = 0
        private set

    fun retain(bitmap: Bitmap) = synchronized(lock) { shown[bitmap] = (shown[bitmap] ?: 0) + 1 }

    fun release(bitmap: Bitmap) {
        val offer = synchronized(lock) {
            val count = (shown[bitmap] ?: 1) - 1
            if (count > 0) { shown[bitmap] = count; false } else { shown.remove(bitmap); evictedWhileShown.remove(bitmap) }
        }
        if (offer) offer(bitmap)
    }

    /** [bitmap] left the cache: reused now, or once the page view showing it lets go. */
    fun evicted(bitmap: Bitmap) {
        val now = synchronized(lock) { if (bitmap in shown) { evictedWhileShown += bitmap; false } else true }
        if (now) offer(bitmap)
    }

    /** A bitmap nobody shows or caches any more (a rendered page turned into another bitmap, say). */
    fun offer(bitmap: Bitmap) {
        if (bitmap.isRecycled || !bitmap.isMutable) return
        val keep = synchronized(lock) {
            if (bitmap in shown || free.any { it === bitmap }) return
            val bytes = bitmap.allocationByteCount.toLong()
            if (freeBytes + bytes <= capBytes) { free.addLast(bitmap); freeBytes += bytes; true } else false
        }
        if (!keep) bitmap.recycle()
    }

    /** A free bitmap reconfigured to [width] x [height] ARGB_8888, or null when none is large enough. */
    fun obtain(width: Int, height: Int): Bitmap? {
        val needed = width.toLong() * height * 4
        val bitmap = synchronized(lock) {
            val found = free.firstOrNull { it.allocationByteCount >= needed && it.allocationByteCount <= needed * 2 } ?: return null
            free.remove(found)
            freeBytes -= found.allocationByteCount
            found
        }
        return try {
            bitmap.reconfigure(width, height, Bitmap.Config.ARGB_8888)
            reused += 1
            bitmap
        } catch (_: IllegalArgumentException) { null }
    }

    fun clear() = synchronized(lock) { free.clear(); freeBytes = 0 }
}

/** Pages a document may have to be measured whole when it opens; a longer one opens on its first page. */
const val PDF_EAGER_SIZE_PAGES = 64

/**
 * Page sizes of a document that may open before every page was measured. [aspects] holds the measured sizes and,
 * for a page not measured yet, the first page's size as an estimate; a render or [loadAll] replaces the estimate.
 */
class LazyPageSizes(val count: Int, measureNow: Int, private val measure: (Int) -> Float) {
    private val known = FloatArray(count) { Float.NaN }
    @Volatile private var snapshot: List<Float> = emptyList()
    @Volatile var measured = 0
        private set

    init {
        for (index in 0 until measureNow.coerceIn(0, count)) learn(index, measure(index))
        publish()
    }

    val complete: Boolean get() = measured >= count

    val aspects: List<Float> get() = snapshot

    /** Records the size of page [index] (a render measures it anyway). */
    fun learn(index: Int, aspect: Float) {
        if (index !in 0 until count || !aspect.isFinite() || aspect <= 0f) return
        synchronized(known) {
            if (known[index].isNaN()) measured += 1
            known[index] = aspect
        }
    }

    private fun publish() {
        synchronized(known) {
            val estimate = known.firstOrNull { !it.isNaN() } ?: 1.414f
            snapshot = List(count) { val value = known[it]; if (value.isNaN()) estimate else value }
        }
    }

    /** Measures every page not known yet, [BATCH] at a time with [read], publishing after each batch. */
    suspend fun loadAll(onBatch: () -> Unit, read: suspend (Int) -> Float) {
        var index = 0
        while (index < count) {
            val end = minOf(count, index + BATCH)
            for (page in index until end) if (synchronized(known) { known[page].isNaN() }) learn(page, read(page))
            publish()
            onBatch()
            index = end
        }
    }

    companion object { const val BATCH = 32 }
}

/**
 * Reads a PDF as one continuous column of pages that zooms from 1x to 5x. A search hit opens at [startPage] (1-based)
 * and marks [query] where Android can locate the words. [ink] is the desktop handwriting drawn over the pages.
 */
@Composable
fun PdfReader(
    file: File,
    startPage: Int = 0,
    query: String = "",
    ink: InkDocument? = null,
    modifier: Modifier = Modifier,
    payload: ch.fasrv.fanotes.json.JsonValue.Obj? = null,
    textFields: List<ch.fasrv.fanotes.desk.NoteTextField> = emptyList(),
    /** True while the pages are written on: [editPane] shows them instead of the reading column (same open file). */
    editing: Boolean = false,
    editPane: (@Composable (source: PdfPageSource, page: Int, onPage: (Int) -> Unit) -> Unit)? = null,
) {
    // Kept out of saved state on purpose: a password must not reach the instance-state bundle.
    var password by remember(file.path) { mutableStateOf("") }
    // The page shown, kept while switching between reading and writing (0-based). Not observed: scrolling recomposes nothing.
    val page = remember(file.path) { intArrayOf((startPage - 1).coerceAtLeast(0)) }
    val readStart = remember(file.path, editing) { page[0] }
    val opener = LocalPdfOpener.current
    val opened by produceState<PdfOpenResult?>(null, file.path, file.lastModified(), password) {
        value = null
        var source: AutoCloseable? = null
        try {
            val result = opener(file, password)
            source = (result as? PdfOpenResult.Ready)?.source as? AutoCloseable
            value = result
            awaitCancellation()
        } finally {
            source?.close()
        }
    }
    when (val result = opened) {
        null -> LoadingState(t(R.string.loading_pdf))
        is PdfOpenResult.Ready -> if (editing && editPane != null) Box(modifier) { editPane(result.source, readStart) { page[0] = it } }
            else PdfReaderContent(result.source, readStart + 1, query, ink, modifier, payload = payload, textFields = textFields, onPage = { page[0] = it })
        is PdfOpenResult.Locked -> {
            if (pdfPasswordSupported(android.os.Build.VERSION.SDK_INT)) PdfPasswordPrompt(result.rejected, modifier) { password = it }
            else EmptyState(Icons.Outlined.Lock, t(R.string.pdf_password_title), t(R.string.pdf_password_unsupported))
        }
        is PdfOpenResult.Failed -> {
            if (result.outOfMemory) EmptyState(Icons.Outlined.PictureAsPdf, t(R.string.pdf_preview_unavailable), t(R.string.too_large_for_memory_body))
            else EmptyState(Icons.Outlined.PictureAsPdf, t(R.string.pdf_preview_unavailable), t(R.string.this_document_may_be_encrypted_or_unreadable_its))
        }
    }
}

@Composable
private fun PdfPasswordPrompt(rejected: Boolean, modifier: Modifier, onSubmit: (String) -> Unit) {
    var typed by remember { mutableStateOf("") }
    Column(modifier.fillMaxWidth().padding(Space.page), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        EmptyState(Icons.Outlined.Lock, t(R.string.pdf_password_title), t(R.string.pdf_password_body))
        OutlinedTextField(
            typed, { typed = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text(t(R.string.pdf_password_label)) },
            isError = rejected,
            supportingText = if (rejected) ({ Text(t(R.string.pdf_password_wrong)) }) else null,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        )
        PrimaryButton(t(R.string.pdf_password_open), { onSubmit(typed) }, Modifier.fillMaxWidth(), enabled = typed.isNotEmpty())
    }
}

/** The pages of an opened [source]. Public so a screenshot test can feed synthetic pages. */
@Composable
fun PdfReaderContent(
    source: PdfPageSource,
    startPage: Int = 0,
    query: String = "",
    ink: InkDocument? = null,
    modifier: Modifier = Modifier,
    zoom: ReaderZoomState = rememberReaderZoomState(),
    payload: ch.fasrv.fanotes.json.JsonValue.Obj? = null,
    textFields: List<ch.fasrv.fanotes.desk.NoteTextField> = emptyList(),
    onPage: (Int) -> Unit = {},
) {
    val count = source.aspects.size
    val first = (startPage - 1).coerceIn(0, (count - 1).coerceAtLeast(0))
    val listState = rememberLazyListState(initialFirstVisibleItemIndex = first)
    val words = remember(query) { query.split(Regex("\\s+")).filter { it.length >= 2 } }
    val markColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.32f).let {
        android.graphics.Color.argb((it.alpha * 255).toInt(), (it.red * 255).toInt(), (it.green * 255).toInt(), (it.blue * 255).toInt())
    }
    val frameKey = payload?.double("pdfFrame")
    // A long document opens before every page was measured; the sizes come in batches in the background, and the
    // ink is laid out only once every page size is known (until then the pages show without it).
    var sizesVersion by remember(source.id) { mutableIntStateOf(0) }
    LaunchedEffect(source.id) { if (!source.aspectsComplete) source.loadAllAspects { sizesVersion += 1 } }
    val sizesComplete = sizesVersion >= 0 && source.aspectsComplete
    // Boxes on the desktop's blank side pages are not on these pages: never drawn here.
    val shownFields = remember(textFields) { textFields.filter { it.text.isNotBlank() && !it.side } }
    val layout = remember(source.id, sizesVersion, ink?.updatedAt, ink?.strokes?.size, ink?.sourceWidth, ink?.sourceHeight, frameKey, payload != null, shownFields.isNotEmpty()) {
        val base = pdfReaderLayout(source, ink.takeIf { sizesComplete }, payload)
        if (shownFields.isEmpty() || !sizesComplete) base else {
            val (pages, border) = pdfReaderTextPages(source, ink, payload)
            PdfReaderLayout(base.aspects, base.turns, base.inkPages, pages, border)
        }
    }
    val inkPages = layout.inkPages
    val boxes = if (layout.textPages == null) emptyList() else shownFields
    val inkKey = (if (inkPages == null) "-" else "${ink?.updatedAt}:${ink?.strokes?.size}") + (if (boxes.isEmpty()) "" else ":tf" + boxes.hashCode())
    LaunchedEffect(listState) { snapshotFlow { listState.firstVisibleItemIndex }.collect(onPage) }
    // Neighbours of the pages on screen are rendered ahead into the cache (one page above and below).
    val words0 = words
    LaunchedEffect(source.id, listState, layout, inkKey, words0, zoom.zoom) {
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.map { it.index } to listState.layoutInfo.viewportSize.width }
            .collectLatest { (visible, viewportW) ->
                if (visible.isEmpty() || viewportW <= 0) return@collectLatest
                delay(120)
                val wanted = listOf(visible.first() - 1, visible.last() + 1).filter { it in layout.aspects.indices && it !in visible }
                for (index in wanted) {
                    val aspect = layout.aspects.getOrElse(index) { 1.414f }
                    val target = pdfRenderTarget(viewportW * zoom.zoom, zoom.zoom, aspect)
                    val key = pdfPageKey(source.id, index, target, pdfPageFlavor(words0, inkKey, layout.turns.getOrElse(index) { 0 }))
                    if (PdfPageCache.contains(key)) continue
                    val rendered = try {
                        renderPdfPage(source, index, target, words0, markColor, ink, inkPages?.getOrNull(index), layout.turns.getOrElse(index) { 0 }, PdfPageBoxes.of(layout, boxes, index))
                    } catch (cancelled: CancellationException) { throw cancelled } catch (_: Throwable) { null } ?: continue
                    PdfPageCache.put(key, rendered.bitmap)
                }
            }
    }
    var startMatches by remember(source.id, query) { mutableStateOf<Int?>(null) }
    Column(modifier.fillMaxSize()) {
        // The exact spot of a hit cannot always be marked: without the text layer, or when the words are not found there.
        if (query.isNotBlank() && (!pdfTextLayerAvailable() || startMatches == 0)) {
            Text(t(R.string.doc_highlight_unavailable), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = Space.page, vertical = 4.dp))
        }
        ZoomablePages(layout.aspects, Modifier.weight(1f).fillMaxWidth().background(LocalCompanionSemantics.current.sunken), zoom, listState) { index, widthPx, _ ->
            PdfPageView(source, index, widthPx, words, markColor, ink, inkPages?.getOrNull(index), inkKey, layout.aspects.getOrElse(index) { 1.414f }, layout.turns.getOrElse(index) { 0 }, zoom.zoom, PdfPageBoxes.of(layout, boxes, index)) { matches -> if (index == first) startMatches = matches }
        }
    }
}

@Composable
private fun PdfPageView(
    source: PdfPageSource,
    index: Int,
    widthPx: Int,
    words: List<String>,
    mark: Int,
    ink: InkDocument?,
    inkPage: ch.fasrv.fanotes.ink.PdfInkPage?,
    inkKey: String,
    aspect: Float,
    turn: Int,
    zoom: Float,
    boxes: PdfPageBoxes?,
    onMatches: (Int) -> Unit,
) {
    val target = pdfRenderTarget(widthPx.toFloat(), zoom, aspect)
    val flavor = pdfPageFlavor(words, inkKey, turn)
    fun key(width: Int) = pdfPageKey(source.id, index, width, flavor)
    var shown by remember(source.id, index) { mutableStateOf(PdfPageCache.get(key(target))) }
    var failed by remember(source.id, index) { mutableStateOf(false) }
    LaunchedEffect(source.id, index, target, flavor) {
        PdfPageCache.get(key(target))?.let { shown = it; failed = false; return@LaunchedEffect }
        // A zoom change settles first; the older bitmap stays on screen meanwhile.
        if (shown != null) delay(250)
        suspend fun draw(width: Int): PdfPageRender = renderPdfPage(source, index, width, words, mark, ink, inkPage, turn, boxes)
        var result: PdfPageRender? = null
        var reduced = false
        try {
            result = draw(target)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: OutOfMemoryError) {
            // Free what the cache holds, then try once more at half the width.
            PdfPageCache.clear()
            PdfBitmapPool.clear()
            reduced = true
            result = try { draw((target / 2).coerceAtLeast(1)) } catch (cancelled: CancellationException) { throw cancelled } catch (_: Throwable) { null }
        } catch (_: Throwable) {
            result = null
        }
        if (result == null) { failed = true; return@LaunchedEffect }
        failed = false
        // A half-width retry is shown but not cached under the full width, so the page renders sharp again later.
        if (!reduced) PdfPageCache.put(key(target), result.bitmap)
        shown = result.bitmap
        onMatches(result.matches)
    }
    val image = shown
    // While this view shows the bitmap, the pool never reuses or recycles it (even after the cache evicted it).
    if (image != null) DisposableEffect(image) {
        PdfBitmapPool.retain(image)
        onDispose { PdfBitmapPool.release(image) }
    }
    Box(Modifier.fillMaxSize().background(Color.White), contentAlignment = Alignment.Center) {
        if (image != null) {
            val bitmap = remember(image) { image.asImageBitmap() }
            Image(bitmap, t(R.string.pdf_page, index + 1), Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds, filterQuality = FilterQuality.Medium)
        } else if (failed) {
            Text(t(R.string.pdf_page_unavailable, index + 1), style = MaterialTheme.typography.bodyMedium, color = Color(0xFF55596B), modifier = Modifier.padding(16.dp))
        }
    }
}

/** Zoom levels a page is rendered at: a zoom between two renders at the next one up, so close zooms share pages. */
private val PDF_ZOOM_BUCKETS = floatArrayOf(1f, 1.25f, 1.5f, 2f, 2.5f, 3f, 4f, 5f)

/**
 * The width page bitmaps are rendered at for a page shown [shownWidth] px wide at [zoom]: the width at the next zoom
 * bucket up (never narrower than shown), capped like [ReaderZoomMath.renderWidth].
 */
fun pdfRenderTarget(shownWidth: Float, zoom: Float, aspect: Float): Int {
    val z = ReaderZoomMath.clamp(zoom)
    val bucket = PDF_ZOOM_BUCKETS.firstOrNull { it >= z - 1e-3f } ?: ReaderZoomMath.MAX
    return ReaderZoomMath.renderWidth(kotlin.math.max(shownWidth, shownWidth / z * bucket), aspect)
}

internal fun pdfPageFlavor(words: List<String>, inkKey: String, turn: Int) = "${words.joinToString(",")}:$inkKey:$turn"

internal fun pdfPageKey(sourceId: String, index: Int, width: Int, flavor: String) = "$sourceId:$index:$width:$flavor"

/** Page [index] at [width] px with the search marks and, when laid out, the ink over it. Cancellable before the ink. */
internal suspend fun renderPdfPage(source: PdfPageSource, index: Int, width: Int, words: List<String>, mark: Int, ink: InkDocument?, inkPage: ch.fasrv.fanotes.ink.PdfInkPage?, turn: Int, boxes: PdfPageBoxes? = null): PdfPageRender {
    val rendered = source.renderTurned(index, width, words, mark, turn)
    if (ink != null && inkPage != null) {
        try {
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
        } catch (cancelled: CancellationException) {
            PdfBitmapPool.offer(rendered.bitmap)
            throw cancelled
        }
        withContext(Dispatchers.Default) { drawInkOnPdfPage(rendered.bitmap, ink, inkPage) }
    }
    // Text boxes lie over the ink, as on the desktop.
    if (boxes != null) withContext(Dispatchers.Default) { drawTextBoxesOnPdfPage(rendered.bitmap, boxes) }
    return rendered
}

/** The text boxes on one page of the reader and the box of that page they are placed on. */
class PdfPageBoxes(val page: ch.fasrv.fanotes.ink.PdfInkPage, val border: Double, val fields: List<ch.fasrv.fanotes.desk.NoteTextField>) {
    companion object {
        fun of(layout: PdfReaderLayout, fields: List<ch.fasrv.fanotes.desk.NoteTextField>, index: Int): PdfPageBoxes? {
            val page = layout.textPages?.getOrNull(index) ?: return null
            val own = fields.filter { it.page == index + 1 }
            return if (own.isEmpty()) null else PdfPageBoxes(page, layout.textBorder, own)
        }
    }
}

/**
 * Draws [boxes] into [bitmap], which holds their page at any resolution, where the desktop shows them (see
 * ch.fasrv.fanotes.desk.NoteTextFieldSurface), over the ink.
 */
internal fun drawTextBoxesOnPdfPage(bitmap: Bitmap, boxes: PdfPageBoxes) {
    val page = boxes.page
    if (page.width <= 0.0) return
    val surface = ch.fasrv.fanotes.desk.NoteTextFieldSurface.pdf(listOf(page), page.left + page.width, page.top + page.height, boxes.border)
    val painter = TextBoxPainter()
    val canvas = android.graphics.Canvas(bitmap)
    val scale = (bitmap.width / page.width).toFloat()
    canvas.scale(scale, scale)
    canvas.translate(-page.left.toFloat(), -page.top.toFloat())
    for (field in boxes.fields) {
        val box = surface.box(field) ?: continue
        val layout = painter.layout(field, box.width.toFloat(), box.fontPx.toFloat(), (ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_MIN_HEIGHT_EM * box.fontPx).toFloat())
        painter.draw(canvas, layout, field, box.left.toFloat(), box.top.toFloat(), 1f / scale, "", box.fontPx.toFloat())
    }
}
