package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.VaultEntry
import ch.fasrv.fanotes.vault.VaultNode
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.yield

/** A document the user can open in Kanti+: a note (with its worksheets) or a PDF note. */
data class DocSource(
    val path: String,
    val title: String,
    val kind: String,
    /** Changes whenever the document or anything it embeds changes. */
    val fingerprint: String,
    val modifiedAt: Long = 0,
)

/** Opening target of a search hit: page 1-based (0 = start) and the words to highlight. */
data class DocTarget(val page: Int, val label: String, val query: String)

const val DOC_KIND_NOTE = "note"
const val DOC_KIND_PDF = "pdf"

data class IndexPlan(val read: List<DocSource>, val resume: List<DocSource>, val remove: List<String>) {
    val work get() = read.size + resume.size + remove.size
}

/**
 * What to do for every document. New, edited, re-extracted and due-for-retry documents are read
 * again from the start; an interrupted read resumes; documents that are gone or no longer
 * accessible are removed. Unsupported documents wait until their file changes.
 */
fun planIndex(sources: List<DocSource>, records: List<DocRecord>, now: Long): IndexPlan {
    val byPath = records.associateBy { it.path }
    val read = mutableListOf<DocSource>()
    val resume = mutableListOf<DocSource>()
    for (source in sources.sortedByDescending { it.modifiedAt }) {
        val record = byPath[source.path]
        when {
            record == null -> read += source
            record.fingerprint != source.fingerprint || record.extractor < DOC_EXTRACTOR_VERSION -> read += source
            record.status == DocStatus.Pending -> resume += source
            record.status == DocStatus.Failed && record.nextRetryAt <= now -> read += source
            else -> Unit
        }
    }
    val live = sources.map { it.path }.toSet()
    return IndexPlan(read, resume, records.map { it.path }.filter { it !in live })
}

class DocExtractionException(val problem: DocProblem, val retryable: Boolean, message: String = problem.id) : Exception(message)

/** One open document. Implementations hold at most one page in memory at a time. */
interface ExtractionSession : AutoCloseable {
    val pageCount: Int
    /** Reads page [index] (0-based). A page that cannot be read returns an entry with a problem. */
    fun page(index: Int): PageEntry
    /** Content that is not a page of the original, such as worksheets or PDF annotations. */
    fun extras(): List<PageEntry> = emptyList()
    val stamp: String get() = ""
    /**
     * Text recognition for a page that [page] or [extras] returned as [DocProblem.OcrDeferred] ([page] 1-based,
     * [label] as stored). Null when this session cannot recognise it; the page is then recorded as failed.
     */
    fun recognize(page: Int, label: String): PageEntry? = null
}

fun interface DocExtractor { fun open(source: DocSource): ExtractionSession }

data class DocProgress(val done: Int, val total: Int, val current: String = "", val page: Int = 0, val pages: Int = 0)

/** [remaining]: planned documents not reached (stopped early). [pages]: pages written (OCR tier: pages recognised). */
data class DocRunResult(val indexed: Int, val failed: Int, val removed: Int, val cancelled: Boolean, val remaining: Int = 0, val pages: Int = 0)

/** Highest page read per document; later pages are recorded as a limit, not silently dropped. */
const val DOC_MAX_PAGES = 500

/** Small documents read back to back share one commit for at most this long. */
const val DOC_GROUP_COMMIT_MS = 120L

/**
 * Reads planned documents one at a time. Small documents are committed in groups ([DOC_GROUP_COMMIT_MS]), a long one
 * every [batch] pages, so cancellation, a killed process or a WorkManager time limit loses little. [keepGoing] is
 * checked between pages (pause, deadline, account); coroutine cancellation is honoured as well.
 *
 * [run] is the cheap tier: text layers, Markdown, transcripts, desktop OCR. Pages that need text recognition come back
 * from the extractor as [DocProblem.OcrDeferred] and are left to [recognizeDeferred], which runs only under good
 * conditions and commits after every page, so it resumes per page.
 */
class DocIndexRunner(
    private val index: DocIndex,
    private val extractor: DocExtractor,
    private val now: () -> Long = System::currentTimeMillis,
    private val batch: Int = 4,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    suspend fun run(sources: List<DocSource>, keepGoing: () -> Boolean = { true }, progress: (DocProgress) -> Unit = {}): DocRunResult {
        val job = currentCoroutineContext()[Job]
        val plan = planIndex(sources, index.documents(), now())
        val total = plan.work
        if (plan.remove.isNotEmpty()) index.batch { for (path in plan.remove) index.remove(path) }
        var done = plan.remove.size
        var indexed = 0
        var failed = 0
        var pages = 0
        progress(DocProgress(done, total))
        val queue = plan.resume.map { it to true } + plan.read.map { it to false }
        var cursor = 0
        while (cursor < queue.size) {
            currentCoroutineContext().ensureActive()
            if (!keepGoing()) return DocRunResult(indexed, failed, plan.remove.size, true, queue.size - cursor, pages)
            // One group: documents back to back in one transaction, no suspension inside (a transaction is bound to its thread).
            var stopped = false
            index.batch {
                val started = clock()
                while (cursor < queue.size) {
                    val (source, resuming) = queue[cursor]
                    val outcome = readOne(source, resuming, job, keepGoing) { page, count -> progress(DocProgress(done, total, source.title, page, count)) }
                    when (outcome.kind) {
                        Outcome.Indexed -> indexed++
                        Outcome.Failed -> failed++
                        Outcome.Stopped -> { stopped = true }
                    }
                    pages += outcome.pages
                    if (stopped) break
                    cursor++
                    done++
                    progress(DocProgress(done, total))
                    if (clock() - started >= DOC_GROUP_COMMIT_MS || !keepGoing()) break
                }
            }
            if (stopped) return DocRunResult(indexed, failed, plan.remove.size, true, queue.size - cursor, pages)
            yield()
        }
        return DocRunResult(indexed, failed, plan.remove.size, false, 0, pages)
    }

    private enum class Outcome { Indexed, Failed, Stopped }
    private class Read(val kind: Outcome, val pages: Int = 0)

    private fun readOne(source: DocSource, resuming: Boolean, job: Job?, keepGoing: () -> Boolean, onPage: (Int, Int) -> Unit): Read {
        val previous = index.document(source.path)
        val start = if (resuming) previous?.resumePage ?: 0 else 0
        if (!resuming) index.begin(DocRecord(source.path, source.title, source.kind, source.fingerprint, attempts = previous?.attempts ?: 0))
        val session = try {
            extractor.open(source)
        } catch (error: DocExtractionException) {
            index.fail(source.path, error.problem, now(), error.retryable); return Read(Outcome.Failed)
        } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            index.fail(source.path, DocProblem.Unreadable, now(), true); return Read(Outcome.Failed)
        }
        var written = 0
        session.use { open ->
            if (open.stamp.isNotBlank()) index.document(source.path)?.let { index.putRecord(it.copy(stamp = open.stamp)) }
            val last = minOf(open.pageCount, DOC_MAX_PAGES)
            val pending = mutableListOf<PageEntry>()
            var cursor = start
            while (cursor < last) {
                job?.ensureActive()
                if (!keepGoing()) { index.addPages(source.path, source.title, pending, cursor); return Read(Outcome.Stopped, written + pending.size) }
                onPage(cursor + 1, open.pageCount)
                val entry = try {
                    open.page(cursor)
                } catch (error: Exception) {
                    if (error is kotlinx.coroutines.CancellationException) throw error
                    PageEntry(cursor + 1, "", PageSource.None, 0.0, if (error is DocExtractionException) error.problem else DocProblem.Unreadable)
                }
                pending += entry
                cursor++
                if (pending.size >= batch) { index.addPages(source.path, source.title, pending, cursor); written += pending.size; pending.clear() }
            }
            val extras = runCatching { open.extras() }.getOrElse { if (it is kotlinx.coroutines.CancellationException) throw it; emptyList() }
            index.addPages(source.path, source.title, pending + extras, cursor)
            written += pending.size + extras.size
            val limit = open.pageCount > DOC_MAX_PAGES
            val anyProblem = limit || index.problemPages(source.path) > 0
            index.finish(source.path, if (anyProblem) DocStatus.Partial else DocStatus.Indexed, if (limit) DocProblem.PageLimit else DocProblem.None, now())
        }
        return Read(Outcome.Indexed, written)
    }

    /**
     * The expensive tier: text recognition for deferred pages, newest documents first, one committed page at a time.
     * Only documents whose cheap read is current are touched (an edited one is read again by [run] first).
     */
    suspend fun recognizeDeferred(sources: List<DocSource>, keepGoing: () -> Boolean = { true }, progress: (DocProgress) -> Unit = {}): DocRunResult {
        val deferred = index.deferredPages()
        if (deferred.isEmpty()) return DocRunResult(0, 0, 0, false)
        val byPath = sources.associateBy { it.path }
        val order = deferred.keys.mapNotNull { byPath[it] }.sortedByDescending { it.modifiedAt }
        val total = order.sumOf { deferred[it.path]!!.size }
        var done = 0
        var documents = 0
        var failed = 0
        for ((position, source) in order.withIndex()) {
            currentCoroutineContext().ensureActive()
            if (!keepGoing()) return DocRunResult(documents, failed, 0, true, order.size - position, done)
            val record = index.document(source.path) ?: continue
            if (record.fingerprint != source.fingerprint || record.status == DocStatus.Pending) continue
            val session = try {
                extractor.open(source)
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                // The cheap tier read this file a moment ago; leave it for the next run rather than failing the document.
                failed++
                continue
            }
            session.use { open ->
                for ((page, label) in deferred[source.path]!!) {
                    currentCoroutineContext().ensureActive()
                    if (!keepGoing()) return DocRunResult(documents, failed, 0, true, order.size - position, done)
                    progress(DocProgress(done, total, source.title, page, 0))
                    val entry = try {
                        open.recognize(page, label)
                    } catch (error: Exception) {
                        if (error is kotlinx.coroutines.CancellationException) throw error
                        null
                    } ?: PageEntry(page, "", PageSource.None, 0.0, DocProblem.OcrFailed, label)
                    // A recogniser that answers "deferred" again would loop forever: record it as failed instead.
                    val stored = if (entry.problem == DocProblem.OcrDeferred) entry.copy(problem = DocProblem.OcrFailed) else entry
                    index.replacePage(source.path, source.title, stored.copy(page = page, label = label))
                    done++
                    yield()
                }
            }
            val current = index.document(source.path) ?: continue
            val partial = current.problem == DocProblem.PageLimit || index.problemPages(source.path) > 0
            index.finish(source.path, if (partial) DocStatus.Partial else DocStatus.Indexed, current.problem, now())
            documents++
        }
        return DocRunResult(documents, failed, 0, false, 0, done)
    }
}

/**
 * Every document the Notes library shows, with a fingerprint over the files its text comes from. Pure: [files] is
 * one walk of the vault, [notes] the library's notes, [worksheetIds] the worksheets a note embeds (cached by stamp
 * by the caller, so an unchanged note is never read). The fingerprint format matches earlier versions exactly, so an
 * existing index is not read again after an update. Only a PDF that does not show the handwriting of its name ([notShown], asked
 * where a text note has the name, here or on its way: [awaited]) gets another one, so words an earlier version found under it go.
 */
fun docSources(files: List<VaultEntry>, notes: List<VaultNode>, title: (VaultNode) -> String, notShown: (pdf: String) -> Boolean = { false }, worksheetIds: (path: String, stamp: String) -> List<String>, awaited: Collection<String> = emptyList()): List<DocSource> {
    val byPath = HashMap<String, VaultEntry>(files.size * 2)
    // The first non-JSON file of a worksheet id, in walk order (as the earlier per-id scan found it).
    val worksheetImages = HashMap<String, String>()
    for (file in files) {
        byPath[file.path] = file
        if (file.path.startsWith(WORKSHEET_PREFIX) && !file.path.endsWith(".json")) {
            val rest = file.path.substring(WORKSHEET_PREFIX.length)
            val dot = rest.indexOf('.')
            if (dot > 0) worksheetImages.putIfAbsent(rest.substring(0, dot), file.path)
        }
    }
    fun stat(path: String) = byPath[path]?.let { "${it.size}:${it.mtimeMs}" } ?: "-"
    val beside = ch.fasrv.fanotes.vault.pdfsBesideNotes(byPath.keys + awaited)
    return notes.map { node ->
        val pdf = node.kind == NoteKind.PDF
        val stem = node.path.substringBeforeLast('.')
        val own = stat(node.path)
        val deps = if (pdf) "" else worksheetIds(node.path, own).joinToString(",") { id ->
            worksheetImages[id]?.let(::stat).orEmpty() + "/" + stat("$WORKSHEET_PREFIX$id.json")
        }
        DocSource(node.path, title(node), if (pdf) DOC_KIND_PDF else DOC_KIND_NOTE, listOf(own, stat("$stem.famd"), stat("$stem.md"), deps).joinToString("|") + (if (pdf && node.path in beside && notShown(node.path)) "|not shown" else ""), node.modifiedAt)
    }
}

private const val WORKSHEET_PREFIX = ".fanotes/worksheets/"

private val WORKSHEET_MARKER = Regex("""<!--\s*fanotes-worksheet:([A-Za-z0-9_-]{1,96})\s*-->""")

/** Worksheet ids embedded in a note's text. */
fun worksheetIdsIn(text: String): List<String> = WORKSHEET_MARKER.findAll(text).map { it.groupValues[1] }.toList()
