package ch.fasrv.fanotes

import android.content.Context
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import ch.fasrv.fanotes.desk.DOC_INDEX_ENTRY_CHARS
import ch.fasrv.fanotes.desk.DOC_INDEX_PDF
import ch.fasrv.fanotes.desk.DOC_INDEX_TOTAL_CHARS
import ch.fasrv.fanotes.desk.DocIndexEntry
import ch.fasrv.fanotes.desk.DocIndexStatus
import ch.fasrv.fanotes.desk.DocSource
import ch.fasrv.fanotes.desk.SearchHit
import ch.fasrv.fanotes.desk.desktopPageTextPages
import ch.fasrv.fanotes.desk.desktopPageTextSidecar
import ch.fasrv.fanotes.desk.desktopPdfOcrPages
import ch.fasrv.fanotes.desk.desktopPdfOcrSidecar
import ch.fasrv.fanotes.desk.docIndexDeleteLine
import ch.fasrv.fanotes.desk.docIndexJournal
import ch.fasrv.fanotes.desk.docIndexLine
import ch.fasrv.fanotes.desk.docIndexNeedsCompaction
import ch.fasrv.fanotes.desk.docSources
import ch.fasrv.fanotes.desk.famdSearchLines
import ch.fasrv.fanotes.desk.noteIndexEntries
import ch.fasrv.fanotes.desk.parseDocIndex
import ch.fasrv.fanotes.desk.pdfByteStamp
import ch.fasrv.fanotes.desk.pdfIndexEntry
import ch.fasrv.fanotes.desk.planDocIndex
import ch.fasrv.fanotes.desk.searchDocIndex
import ch.fasrv.fanotes.desk.syncedPdfPages
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.study.PdfTextApi
import ch.fasrv.fanotes.study.PdfTextSnapshot
import ch.fasrv.fanotes.study.linesFromRuns
import ch.fasrv.fanotes.study.searchPageTexts
import ch.fasrv.fanotes.vault.VaultEntry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/**
 * The local search index of the open vault (see `desk/DocIndex.kt`). It is read from its journal file once, built
 * and updated on a single background thread at low priority, and queried from memory. A query never reads the vault.
 * Only files whose size or modification time changed are read again, so the build continues where it stopped.
 */
class DocIndexService(private val context: Context, private val graph: AppGraph) {
    val status = MutableStateFlow(DocIndexStatus())
    /** What the last finished build covered; [InkBacklog] reads the handwriting in it. */
    val sources = MutableStateFlow<IndexedSources?>(null)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO.limitedParallelism(1))
    private val entries = ConcurrentHashMap<String, DocIndexEntry>()
    private var loadedVault: String? = null
    private var journalLines = 0
    private var totalChars = 0L
    private var job: Job? = null
    private val gate = ch.fasrv.fanotes.desk.RefreshGate()
    private var pending: Job? = null

    private fun journalFile(vaultId: String): File {
        val digest = MessageDigest.getInstance("SHA-256").digest(vaultId.toByteArray()).joinToString("") { "%02x".format(it) }.take(32)
        return File(File(context.filesDir, "doc-index").apply { mkdirs() }, "$digest.jsonl")
    }

    /** Loads the journal of the current vault (and drops the one of a vault that was closed). */
    @Synchronized
    private fun load(): File {
        val vaultId = graph.vaultId
        val file = journalFile(vaultId)
        if (loadedVault != vaultId) {
            entries.clear()
            journalLines = 0
            totalChars = 0
            val parsed = runCatching { parseDocIndex(file.takeIf { it.isFile && it.length() < 400L * 1024 * 1024 }?.readText()) }.getOrNull()
            if (parsed != null) {
                for (entry in parsed.entries) entries[entry.key] = entry
                journalLines = parsed.lines
                totalChars = parsed.entries.sumOf { it.text.length.toLong() }
            }
            loadedVault = vaultId
        }
        return file
    }

    /** Starts an update unless one runs. Called when the app starts, when the search opens and when files changed. */
    fun refresh() {
        if (!gate.request()) return
        job = scope.launch {
            try {
                do { runCatching { build() } } while (gate.finished())
            } catch (cancelled: CancellationException) {
                gate.abandon()
                throw cancelled
            }
        }
    }

    /** A note was saved or synced: update in a few seconds, once for many changes. */
    fun changed() {
        pending?.cancel()
        pending = scope.launch {
            delay(4_000)
            refresh()
        }
    }

    /** This device has a new reading of the open note's handwriting. */
    fun readAgain(path: String) {
        scope.launch {
            val files = sources.value ?: return@launch
            // The open path can be the note's X.md while the index lists X.famd or X.fanote.
            val stem = path.substringBeforeLast('.')
            for (source in files.list) if (source.path.substringBeforeLast('.') == stem) inkOf(files, source)?.let { putHandwriting(files, source, it) }
        }
    }

    /** The handwriting of a listed file; null when it has none, cannot be read or belongs to a vault that was closed. */
    suspend fun inkOf(files: IndexedSources, source: DocSource): NoteInk? = withContext(Dispatchers.IO) {
        if (files.vaultId != graph.vaultId) return@withContext null
        val famdText = runCatching { famdText(source) }.getOrNull() ?: return@withContext null
        val document = runCatching { ch.fasrv.fanotes.famd.readFamdForEdit(famdText.toByteArray(), "", null).document }.getOrNull() ?: return@withContext null
        val strokes = ch.fasrv.fanotes.recognition.handwritingStrokes(document.strokes)
        if (strokes.isEmpty() || files.vaultId != graph.vaultId) null
        else NoteInk(famdText, strokes, document.sourceWidth, document.sourceHeight, ch.fasrv.fanotes.recognition.inkReadingKey(strokes))
    }

    /** Makes the handwriting entry of [source] again, without a look at the vault. A file that changed since is left to the next [build]. */
    suspend fun putHandwriting(files: IndexedSources, source: DocSource, ink: NoteInk) = withContext(scope.coroutineContext.minusKey(Job)) {
        val file = load()
        if (loadedVault != files.vaultId) return@withContext
        val known = KINDS.any { entries[ch.fasrv.fanotes.desk.docIndexKey(source.path, it)]?.signature == source.signature }
        val made = if (known) noteIndexEntries(source, null, handwritingLines(ink.famdText)).firstOrNull() else null
        if (made == null || entries[made.key] == made) return@withContext
        entries[made.key]?.let { totalChars -= it.text.length }
        entries[made.key] = made
        totalChars += made.text.length
        append(file, docIndexLine(made) + "\n")
    }

    /** The handwriting part of a listed file. */
    private fun famdText(source: DocSource): String? {
        if (source.fanote) {
            val parts = ch.fasrv.fanotes.vault.readFanoteParts(graph.vault, source.path, FAMD_BYTES.toLong()) ?: return null
            return famdText(parts.famd?.decodeToString(), parts.markdown?.decodeToString())
        }
        return famdText(companionText(source), source.markdownPath?.let { graph.vault.readHead(it, NOTE_BYTES)?.bytes?.decodeToString() })
    }

    /** The `.famd` part, or a Markdown note that carries its handwriting itself. */
    private fun famdText(famd: String?, markdown: String?) = famd ?: markdown?.takeIf { it.contains("fanotes-famd:") }

    private fun companionText(source: DocSource): String? =
        source.famdPath?.let { path -> graph.vault.readHead(path, FAMD_BYTES)?.takeIf { it.complete }?.bytes?.decodeToString() }

    /** The handwriting lines of a note file with this device's reading of exactly that ink. */
    private fun handwritingLines(famdText: String?): String {
        val payload = famdText?.let { text -> runCatching { parseFamd(text, unpackPoints = false).payload }.getOrNull() }
        val stored = famdSearchLines(payload)
        if (famdText == null || payload?.obj("ink") == null || graph.inkReadings.isEmpty) return stored
        val strokes = runCatching { ch.fasrv.fanotes.famd.readFamdForEdit(famdText.toByteArray(), "", null).document.strokes }.getOrNull() ?: return stored
        val handwriting = ch.fasrv.fanotes.recognition.handwritingStrokes(strokes)
        if (handwriting.isEmpty()) return stored
        // A page this reader has not read yet still has the reading of an older one.
        val reading = (ch.fasrv.fanotes.recognition.SEARCH_READER_VERSION downTo 1).firstNotNullOfOrNull { graph.inkReadings.read(ch.fasrv.fanotes.recognition.inkReadingKey(handwriting, it)) }
        return ch.fasrv.fanotes.recognition.searchableTranscript(stored, reading)
    }

    fun search(query: String, cancelled: () -> Boolean = { false }): List<SearchHit> {
        load()
        return searchDocIndex(entries.values, query, cancelled = cancelled)
    }

    private suspend fun build() {
        val file = load()
        val vaultId = loadedVault
        status.value = status.value.copy(running = true, error = null)
        try {
            val files = withContext(Dispatchers.IO) { graph.vault.walkFiles() }
            val sizes = HashMap<String, Long>(files.size * 2)
            for (entry in files) sizes[entry.path] = entry.size
            val listed = docSources(files, graph.awaitedPaths()) { pdf -> ch.fasrv.fanotes.vault.pdfInkHeld(graph.vault, pdf, graph.awaitedPaths()) != null }
            val plan = planDocIndex(listed, entries.values)
            status.value = DocIndexStatus(total = plan.total, indexed = plan.total - plan.todo.size, running = true)
            if (plan.drop.isNotEmpty()) {
                for (key in plan.drop) entries.remove(key)?.let { totalChars -= it.text.length }
                append(file, plan.drop.joinToString("\n", postfix = "\n") { docIndexDeleteLine(it) })
            }
            val batch = StringBuilder()
            var done = 0
            var lastSave = System.currentTimeMillis()
            for (source in plan.todo) {
                currentCoroutineContext().ensureActive()
                if (vaultId != graph.vaultId) return
                if (totalChars >= DOC_INDEX_TOTAL_CHARS) {
                    status.value = status.value.copy(full = true)
                    break
                }
                // A PDF that crashes the native renderer would be retried at every start: the placeholder goes to the journal
                // first, and the real entry (appended later, so it wins) replaces it when the extraction survives (A-77).
                if (source.type == DOC_INDEX_PDF) append(file, docIndexLine(placeholder(source)) + "\n")
                val made = runCatching { extract(source, sizes[source.path] ?: 0) }.getOrElse { if (it is CancellationException) throw it else emptyList() }
                if (!ch.fasrv.fanotes.desk.stillCurrent(vaultId, graph.vaultId)) return
                val forPath = made.ifEmpty { listOf(placeholder(source)) }
                // A note whose handwriting (or text) is gone keeps no entry of it.
                for (kind in KINDS) {
                    val old = ch.fasrv.fanotes.desk.docIndexKey(source.path, kind)
                    if (forPath.any { it.kind == kind }) continue
                    entries.remove(old)?.let {
                        totalChars -= it.text.length
                        batch.append(docIndexDeleteLine(old)).append('\n')
                    }
                }
                for (entry in forPath) {
                    entries[entry.key]?.let { totalChars -= it.text.length }
                    entries[entry.key] = entry
                    totalChars += entry.text.length
                    batch.append(docIndexLine(entry)).append('\n')
                }
                done += 1
                status.value = status.value.copy(indexed = plan.total - plan.todo.size + done)
                if (batch.length > 1_000_000 || System.currentTimeMillis() - lastSave > 5_000) {
                    append(file, batch.toString())
                    batch.setLength(0)
                    lastSave = System.currentTimeMillis()
                }
                // Give the main thread and sync the disk between files; a large vault takes minutes, not seconds.
                delay(2)
            }
            if (batch.isNotEmpty()) append(file, batch.toString())
            if (docIndexNeedsCompaction(journalLines, entries.size)) {
                val temporary = File(file.parentFile, file.name + ".tmp")
                temporary.writeText(docIndexJournal(entries.values))
                if (temporary.renameTo(file)) journalLines = entries.size
            }
            val covered = plan.total - plan.todo.size + done
            status.value = status.value.copy(total = plan.total, indexed = covered.coerceAtMost(plan.total), running = false)
            if (vaultId != null && vaultId == graph.vaultId) sources.value = IndexedSources(vaultId, listed)
        } catch (cancelled: CancellationException) {
            status.value = status.value.copy(running = false)
            throw cancelled
        } catch (error: Exception) {
            status.value = status.value.copy(running = false, error = "Fehler beim Aufbau")
        }
    }

    private fun append(file: File, text: String) {
        file.appendText(text)
        journalLines += text.count { it == '\n' }
    }

    /** A file that could not be read still gets an entry, so it is not retried until it changes. */
    private fun placeholder(source: DocSource): DocIndexEntry =
        DocIndexEntry(source.path, if (source.type == DOC_INDEX_PDF) DOC_INDEX_PDF else ch.fasrv.fanotes.desk.DOC_INDEX_NOTE, source.signature, ch.fasrv.fanotes.desk.searchHitTitle(source.path), "")

    private fun extract(source: DocSource, size: Long): List<DocIndexEntry> =
        if (source.type == DOC_INDEX_PDF) listOf(extractPdf(source, size)) + noteIndexEntries(source, null, handwritingLines(companionText(source)))
        else extractNote(source)

    /**
     * A `.fanote`: `note.md` and `note.famd` are read by offset from the archive (never the PDF), so a big PDF note
     * costs no more than its text.
     */
    private fun extractFanote(source: DocSource): List<DocIndexEntry> {
        val parts = ch.fasrv.fanotes.vault.readFanoteParts(graph.vault, source.path, FAMD_BYTES.toLong()) ?: return listOf(placeholder(source))
        val markdown = parts.markdown?.decodeToString()
        val famdText = famdText(parts.famd?.decodeToString(), markdown)
        val body = markdown?.let { ch.fasrv.fanotes.famd.stripFamdPayload(it) } ?: famdText?.let { ch.fasrv.fanotes.famd.stripFamdPayload(it) }
        return noteIndexEntries(source, body, handwritingLines(famdText))
    }

    private fun extractNote(source: DocSource): List<DocIndexEntry> {
        if (source.fanote) return extractFanote(source)
        val vault = graph.vault
        val markdown = source.markdownPath?.let { vault.readHead(it, NOTE_BYTES)?.bytes?.decodeToString() }
        val stripped = markdown?.let { ch.fasrv.fanotes.famd.stripFamdPayload(it) }
        val famdText = famdText(companionText(source), markdown)
        val body = stripped ?: famdText?.let { ch.fasrv.fanotes.famd.stripFamdPayload(it) }
        val markdownForIndex = if (source.markdownPath != null) stripped else body
        return noteIndexEntries(source, markdownForIndex, handwritingLines(famdText))
    }

    private fun extractPdf(source: DocSource, size: Long): DocIndexEntry {
        if (size > PDF_BYTES) return pdfIndexEntry(source, emptyList())
        val bytes = graph.vault.read(source.path) ?: return pdfIndexEntry(source, emptyList())
        val synced = syncedText(source.path, bytes)
        var api = PdfTextLayer.api()
        var layer: List<List<String>>? = null
        if (api != PdfTextApi.NONE) {
            val file = File.createTempFile("fanotes-index", ".pdf", context.cacheDir)
            try {
                file.writeBytes(bytes)
                layer = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                    PdfTextLayer.read(api, descriptor, PDF_PAGES, { PdfRenderer(it) })?.map { linesFromRuns(it) }
                }
            } catch (error: LinkageError) {
                if (PdfTextLayer.notice(error)) api = PdfTextApi.NONE
            } catch (_: Exception) {
                layer = null
            } finally {
                file.delete()
            }
        }
        return pdfIndexEntry(source, searchPageTexts(PdfTextSnapshot(api, layer, synced), PDF_PAGES))
    }

    private fun syncedText(path: String, bytes: ByteArray): Map<Int, String> {
        fun text(sidecar: String) = runCatching { graph.vault.read(sidecar)?.decodeToString() }.getOrNull()
        val stamp = pdfByteStamp(bytes)
        val length = bytes.size.toLong()
        return syncedPdfPages(
            desktopPageTextPages(text(desktopPageTextSidecar(path)), path, length, stamp),
            desktopPdfOcrPages(text(desktopPdfOcrSidecar(path)), path, length, stamp),
        )
    }

    private companion object {
        val KINDS = listOf(ch.fasrv.fanotes.desk.DOC_INDEX_NOTE, ch.fasrv.fanotes.desk.DOC_INDEX_DRAWING, DOC_INDEX_PDF)
        const val NOTE_BYTES = DOC_INDEX_ENTRY_CHARS * 3
        const val FAMD_BYTES = 16 * 1024 * 1024
        const val PDF_BYTES = 80L * 1024 * 1024
        const val PDF_PAGES = 400
    }
}


