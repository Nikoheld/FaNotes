package ch.fasrv.fanotes.companion

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.ext.SdkExtensions
import androidx.annotation.RequiresExtension
import ch.fasrv.fanotes.desk.desktopPdfOcrPages
import ch.fasrv.fanotes.desk.desktopPdfOcrSidecar
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.File

/**
 * Android SQLite behind [IndexDb]. Write-ahead logging, so a search reads on its own connection while a pass writes,
 * and `synchronous=NORMAL`: the index is derived data, a lost last commit is simply read again.
 */
class AndroidIndexDb(file: File) : IndexDb {
    private val db = SQLiteDatabase.openDatabase(file, SQLiteDatabase.OpenParams.Builder()
        .addOpenFlags(SQLiteDatabase.CREATE_IF_NECESSARY or SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING)
        .setSynchronousMode("NORMAL")
        .build())
    private fun bind(args: Array<out Any?>): Array<Any?> = args.map { if (it is Boolean) (if (it) 1 else 0) else it }.toTypedArray()
    override fun exec(sql: String, vararg args: Any?) {
        if (args.isEmpty()) db.execSQL(sql) else db.execSQL(sql, bind(args))
    }
    override fun <T> query(sql: String, vararg args: Any?, row: (IndexRow) -> T): List<T> {
        val strings = args.map { it?.toString() }.toTypedArray()
        val cursor: Cursor = db.rawQuery(sql, strings)
        return cursor.use { c ->
            val out = ArrayList<T>(c.count.coerceAtLeast(0))
            val wrapper = object : IndexRow {
                override fun string(index: Int) = if (c.isNull(index)) null else c.getString(index)
                override fun long(index: Int) = if (c.isNull(index)) 0L else c.getLong(index)
                override fun double(index: Int) = if (c.isNull(index)) 0.0 else c.getDouble(index)
            }
            while (c.moveToNext()) out += row(wrapper)
            out
        }
    }
    override fun <T> transaction(block: () -> T): T {
        db.beginTransactionNonExclusive()
        try { val value = block(); db.setTransactionSuccessful(); return value } finally { db.endTransaction() }
    }
    override fun close() = db.close()
}

interface OcrEngine : AutoCloseable { fun recognize(bitmap: Bitmap): OcrResult }

/**
 * Tesseract (LSTM, German model from tessdata_fast, Apache 2.0) running on the device. No network.
 * The model ships in the APK and is copied to private storage on first use.
 */
class TesseractOcr private constructor(private val api: TessBaseAPI) : OcrEngine {
    override fun recognize(bitmap: Bitmap): OcrResult {
        api.setImage(bitmap)
        val text = api.utF8Text.orEmpty()
        val confidence = api.meanConfidence() / 100.0
        api.clear()
        return OcrResult(text, confidence)
    }
    override fun close() = api.recycle()

    companion object {
        const val LANGUAGE = "deu"
        fun open(context: Context): TesseractOcr? = runCatching {
            val root = File(context.noBackupFilesDir, "ocr")
            val data = File(root, "tessdata/$LANGUAGE.traineddata")
            if (!data.isFile || data.length() == 0L) {
                data.parentFile?.mkdirs()
                val temp = File(data.parentFile, "$LANGUAGE.part")
                context.assets.open("tessdata/$LANGUAGE.traineddata").use { input -> temp.outputStream().use { input.copyTo(it) } }
                temp.renameTo(data)
            }
            val api = TessBaseAPI()
            if (!api.init(root.absolutePath, LANGUAGE, TessBaseAPI.OEM_LSTM_ONLY)) { api.recycle(); return null }
            api.pageSegMode = TessBaseAPI.PageSegMode.PSM_AUTO
            TesseractOcr(api)
        }.getOrNull()
    }
}

/** True when this Android version exposes a PDF's text layer (Android 15, or extension 13). */
fun pdfTextLayerAvailable(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R) >= 13

@RequiresExtension(extension = Build.VERSION_CODES.R, version = 13)
private fun pdfPageText(page: PdfRenderer.Page): String = page.textContents.joinToString("\n") { it.text }

/** Nearly uniform pixels: a blank page, which needs no text and is not an OCR failure. */
fun bitmapIsBlank(bitmap: Bitmap): Boolean {
    var sum = 0.0; var squares = 0.0; var n = 0
    val stepX = maxOf(1, bitmap.width / 48); val stepY = maxOf(1, bitmap.height / 64)
    var y = 0
    while (y < bitmap.height) {
        var x = 0
        while (x < bitmap.width) {
            val p = bitmap.getPixel(x, y)
            val l = 0.299 * Color.red(p) + 0.587 * Color.green(p) + 0.114 * Color.blue(p)
            sum += l; squares += l * l; n++; x += stepX
        }
        y += stepY
    }
    if (n == 0) return true
    val mean = sum / n
    return squares / n - mean * mean < 16.0
}

/** Reads notes, worksheets and PDFs for the index. One page bitmap at a time, at most 2400 px. */
class KantiDocExtractor(private val graph: CompanionGraph, private val ocr: () -> OcrEngine?) : DocExtractor {
    override fun open(source: DocSource): ExtractionSession =
        if (source.kind == DOC_KIND_PDF) PdfSession(source) else NoteSession(source)

    private inner class NoteSession(val source: DocSource) : ExtractionSession {
        // A `.fanote` is read from its entries by offset: indexing never unpacks a working copy.
        private val note = try {
            graph.store.peekNote(source.path)
        } catch (error: Exception) { throw DocExtractionException(DocProblem.Unreadable, true) }
        override val pageCount = 1
        override fun page(index: Int) = PageEntry(1, searchableNoteText(note.markdown), PageSource.Markdown)
        override fun extras(): List<PageEntry> {
            val out = mutableListOf<PageEntry>()
            val transcript = transcriptText(note.document.extras.string("searchTranscript").orEmpty())
            if (transcript.isNotBlank()) out += PageEntry(1, transcript, PageSource.Transcript, 0.9, label = "handwriting")
            note.worksheets.forEachIndexed { i, id -> out += worksheet(id, i + 1, recognizeNow = false) }
            return out
        }
        override fun recognize(page: Int, label: String): PageEntry? {
            val number = label.removePrefix("worksheet:").takeIf { label.startsWith("worksheet:") }?.toIntOrNull() ?: return null
            val id = note.worksheets.getOrNull(number - 1) ?: return null
            return worksheet(id, number, recognizeNow = true)
        }
        /** The typed text boxes now; the picture's text recognition only when [recognizeNow] (the OCR tier). */
        private fun worksheet(id: String, number: Int, recognizeNow: Boolean): PageEntry {
            val label = "worksheet:$number"
            val record = graph.vault.read(".fanotes/worksheets/$id.json")?.decodeToString()
            val data = record?.let { runCatching { parseJson(it) as? JsonValue.Obj }.getOrNull() }
            val typed = data?.array("textBoxes")?.items.orEmpty().mapNotNull { (it as? JsonValue.Obj)?.string("text") }.joinToString("\n")
            val file = ch.fasrv.fanotes.famd.safeWorksheetSource(id, data?.string("sourceRelativePath"))?.let { graph.root.resolve(it) }
            if (file == null || !file.isFile) return PageEntry(1, typed, PageSource.Markdown, 1.0, if (typed.isBlank()) DocProblem.ImageUnreadable else DocProblem.None, label)
            if (!recognizeNow) return PageEntry(1, typed, PageSource.Markdown, 1.0, DocProblem.OcrDeferred, label)
            val bitmap = decodeBounded(file) ?: return PageEntry(1, typed, PageSource.Markdown, 1.0, DocProblem.ImageUnreadable, label)
            return try {
                val read = recognize(bitmap)
                val text = listOf(typed, read.first.text).filter { it.isNotBlank() }.joinToString("\n")
                PageEntry(1, text, if (read.first.text.isBlank()) PageSource.Markdown else PageSource.Ocr, read.first.confidence, read.second, label)
            } finally { bitmap.recycle() }
        }
        override fun close() = Unit
    }

    private inner class PdfSession(val source: DocSource) : ExtractionSession {
        private val fanote = ch.fasrv.fanotes.vault.isFanotePath(source.path)
        /** A `.fanote` PDF note: its stored `document.pdf` is streamed into a cache file the renderer can open. */
        private val file = if (!fanote) graph.root.resolve(source.path) else {
            val size = ch.fasrv.fanotes.vault.fanoteEntrySize(graph.vault, source.path, ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF)
            if (size > 96L * 1024 * 1024) throw DocExtractionException(DocProblem.TooLarge, false)
            val temp = File.createTempFile("kanti-index", ".pdf")
            val copied = runCatching { temp.outputStream().use { ch.fasrv.fanotes.vault.copyFanotePdf(graph.vault, source.path, it) } }.getOrDefault(false)
            if (!copied) { temp.delete(); throw DocExtractionException(DocProblem.Unreadable, true) }
            temp
        }
        private val descriptor: ParcelFileDescriptor
        private val renderer: PdfRenderer
        private val desktop: Map<Int, String>
        private var ocrUsed = 0
        /** One page bitmap for the whole document, reused while the page size stays the same. */
        private var canvas: Bitmap? = null
        override val stamp: String
        init {
            if (!file.isFile) throw DocExtractionException(DocProblem.Unreadable, true)
            if (file.length() > 96L * 1024 * 1024) throw DocExtractionException(DocProblem.TooLarge, false)
            stamp = runCatching { pdfFileStamp(file) }.getOrDefault("")
            descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
            renderer = try { PdfRenderer(descriptor) } catch (error: SecurityException) {
                descriptor.close(); throw DocExtractionException(DocProblem.Encrypted, false)
            } catch (error: Exception) {
                descriptor.close(); throw DocExtractionException(DocProblem.Unreadable, false)
            }
            desktop = desktopPdfOcrPages(graph.vault.read(desktopPdfOcrSidecar(source.path))?.decodeToString(), source.path, file.length(), stamp)
        }
        override val pageCount get() = renderer.pageCount
        private val textApi = pdfTextLayerAvailable()

        /** Cheap tier: the text layer or the desktop's OCR. A page that needs recognition is marked deferred. */
        override fun page(index: Int): PageEntry {
            // Without the text API nothing on the page is readable cheaply: the page is not even opened.
            val layer = if (textApi) renderer.openPage(index).use { runCatching { pdfPageText(it) }.getOrDefault("") } else ""
            if (layer.trim().length >= PDF_MIN_TEXT) return PageEntry(index + 1, layer, PageSource.TextLayer)
            desktop[index + 1]?.takeIf { it.isNotBlank() }?.let { return PageEntry(index + 1, it, PageSource.DesktopOcr, 0.8) }
            if (ocrUsed >= PDF_OCR_MAX_PAGES) return PageEntry(index + 1, layer, PageSource.TextLayer, 1.0, DocProblem.OcrLimit)
            ocrUsed++
            return PageEntry(index + 1, layer, PageSource.TextLayer, 1.0, DocProblem.OcrDeferred)
        }

        /** OCR tier: renders page [page] (1-based) into the reused bitmap and recognises it. */
        override fun recognize(page: Int, label: String): PageEntry? {
            if (label.isNotEmpty() || page < 1 || page > renderer.pageCount) return null
            return renderer.openPage(page - 1).use { opened ->
                val layer = if (textApi) runCatching { pdfPageText(opened) }.getOrDefault("") else ""
                val scale = 2400f / maxOf(opened.width, opened.height)
                val width = (opened.width * scale).toInt().coerceAtLeast(1)
                val height = (opened.height * scale).toInt().coerceAtLeast(1)
                val bitmap = canvas?.takeIf { it.width == width && it.height == height && !it.isRecycled }
                    ?: Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { canvas?.recycle(); canvas = it }
                bitmap.eraseColor(android.graphics.Color.WHITE)
                opened.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                val (result, problem) = recognize(bitmap)
                val text = listOf(layer, result.text).filter { it.isNotBlank() }.joinToString("\n")
                PageEntry(page, text, if (result.text.isBlank()) PageSource.TextLayer else PageSource.Ocr, result.confidence, problem)
            }
        }
        override fun extras(): List<PageEntry> {
            val companion = source.path.removeSuffix(".pdf") + ".famd"
            val markdown = if (fanote) ch.fasrv.fanotes.vault.readFanoteNoteSnapshot(graph.vault, source.path)?.markdown.orEmpty()
                else runCatching { graph.store.readNote(source.path).markdown }.getOrDefault("")
            val annotations = searchableNoteText(markdown).trim()
            return if (annotations.isBlank() || (!fanote && !graph.vault.exists(companion))) emptyList() else listOf(PageEntry(1, annotations, PageSource.Markdown, label = "annotations"))
        }
        override fun close() { canvas?.recycle(); canvas = null; renderer.close(); descriptor.close(); if (fanote) file.delete() }
    }

    /** OCR with an orientation retry: rotated or upside-down scans read at 90/180/270 degrees. */
    private fun recognize(bitmap: Bitmap): Pair<OcrResult, DocProblem> {
        if (bitmapIsBlank(bitmap)) return OcrResult("", 1.0) to DocProblem.None
        val engine = ocr() ?: return OcrResult("", 0.0) to DocProblem.NoOcrEngine
        return try {
            val upright = engine.recognize(bitmap)
            val results = mutableListOf(0 to upright)
            if (!ocrUsable(upright) || upright.confidence < 0.6) {
                for (degrees in listOf(90, 270, 180)) {
                    val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, Matrix().apply { postRotate(degrees.toFloat()) }, true)
                    try { results += degrees to engine.recognize(rotated) } finally { rotated.recycle() }
                    if (ocrUsable(results.last().second) && results.last().second.confidence >= 0.75) break
                }
            }
            val best = bestOrientation(results)?.second ?: return OcrResult("", 0.0) to DocProblem.OcrEmpty
            if (!ocrUsable(best)) best to DocProblem.OcrEmpty else best to DocProblem.None
        } catch (error: Throwable) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            OcrResult("", 0.0) to DocProblem.OcrFailed
        }
    }

    private fun decodeBounded(file: File): Bitmap? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2400) sample *= 2
        BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample; inPreferredConfig = Bitmap.Config.ARGB_8888 })
    }.getOrNull()
}

