package ch.fasrv.fanotes.companion

/*
 * Kanti+ document index. App-private SQLite with FTS4, one database per FaNotes account, never
 * written into the synced vault. Not a shared FaNotes format: see docs/DOCUMENT_SEARCH.md.
 */

/** Minimal SQL surface so the same index code runs on Android SQLite and on JDBC in tests. */
interface IndexDb {
    fun exec(sql: String, vararg args: Any?)
    fun <T> query(sql: String, vararg args: Any?, row: (IndexRow) -> T): List<T>
    fun <T> transaction(block: () -> T): T
    fun close()
}

interface IndexRow {
    fun string(index: Int): String?
    fun long(index: Int): Long
    fun double(index: Int): Double
}

const val DOC_INDEX_SCHEMA = 1

/** Bump when extraction improves, so already indexed documents are read again. */
const val DOC_EXTRACTOR_VERSION = 1

enum class DocStatus(val id: String) {
    Indexed("indexed"), Partial("partial"), Pending("pending"), Failed("failed"), Unsupported("unsupported");
    companion object { fun of(id: String?) = entries.firstOrNull { it.id == id } ?: Pending }
}

/** Why a page or a document has no searchable text. Shown to the user as is, never hidden. */
enum class DocProblem(val id: String) {
    None(""), Encrypted("encrypted"), Unreadable("unreadable"), TooLarge("too-large"), OcrFailed("ocr-failed"),
    OcrEmpty("ocr-empty"), OcrLimit("ocr-limit"), PageLimit("page-limit"), NoOcrEngine("no-ocr-engine"), ImageUnreadable("image-unreadable"),
    /** Not a failure: the page needs text recognition, which runs later under good conditions (charging). */
    OcrDeferred("ocr-deferred");
    companion object { fun of(id: String?) = entries.firstOrNull { it.id == id } ?: None }
}

data class DocRecord(
    val path: String,
    val title: String,
    val kind: String,
    val fingerprint: String,
    val stamp: String = "",
    val status: DocStatus = DocStatus.Pending,
    val pages: Int = 0,
    val ocrPages: Int = 0,
    val failedPages: Int = 0,
    val problem: DocProblem = DocProblem.None,
    val attempts: Int = 0,
    val nextRetryAt: Long = 0,
    val indexedAt: Long = 0,
    val resumePage: Int = 0,
    val extractor: Int = DOC_EXTRACTOR_VERSION,
)

data class PageEntry(
    val page: Int,
    val text: String,
    val source: PageSource,
    val confidence: Double = 1.0,
    val problem: DocProblem = DocProblem.None,
    /** Label shown instead of a page number, such as a worksheet. Empty for normal pages. */
    val label: String = "",
)

data class DocHit(
    val path: String,
    val title: String,
    val kind: String,
    val page: Int,
    val label: String,
    val snippet: Snippet,
    val source: PageSource,
    val confidence: Double,
    val score: Double,
    val duplicates: Int = 0,
)

data class DocIndexStats(
    val documents: Int, val pages: Int, val ocrPages: Int, val failed: Int, val unsupported: Int, val pending: Int,
    /** Pages whose text recognition is deferred to a run under good conditions. */
    val ocrWaiting: Int = 0,
)

/** Worksheet ids a note embeds, as last read, keyed by the note file's stamp (so unchanged notes are not read again). */
data class SourceCacheEntry(val stamp: String, val worksheets: List<String>)

/** SQL for "this page has a real problem"; a deferred OCR page is waiting, not failed. */
private const val REAL_PROBLEM = "problem!='' AND problem!='ocr-deferred'"

/** Longest text kept per page. Longer pages are cut, never split into invisible pages. */
const val DOC_MAX_PAGE_CHARS = 20_000

class DocIndex(private val db: IndexDb) {
    init { migrate(); addAuxiliary() }

    /** Additive tables and indexes (no schema bump, so an existing index keeps its OCR text). */
    private fun addAuxiliary() {
        db.exec("CREATE INDEX IF NOT EXISTS pages_problem ON pages(problem)")
        db.exec("CREATE TABLE IF NOT EXISTS source_cache(path TEXT PRIMARY KEY, stamp TEXT, worksheets TEXT)")
    }

    private fun migrate() {
        val version = db.query("PRAGMA user_version") { it.long(0) }.firstOrNull() ?: 0L
        if (version == DOC_INDEX_SCHEMA.toLong()) return
        db.exec("DROP TABLE IF EXISTS source_cache")
        // An older or unknown layout is stale: rebuild rather than guess.
        db.exec("DROP TABLE IF EXISTS pages_fts")
        db.exec("DROP TABLE IF EXISTS pages")
        db.exec("DROP TABLE IF EXISTS docs")
        db.exec("""CREATE TABLE docs(path TEXT PRIMARY KEY, title TEXT, kind TEXT, fingerprint TEXT, stamp TEXT, status TEXT, pages INTEGER,
            ocr_pages INTEGER, failed_pages INTEGER, problem TEXT, attempts INTEGER, next_retry INTEGER, indexed_at INTEGER, resume_page INTEGER, extractor INTEGER)""")
        db.exec("CREATE TABLE pages(id INTEGER PRIMARY KEY, path TEXT, page INTEGER, label TEXT, source TEXT, confidence REAL, problem TEXT, text TEXT)")
        db.exec("CREATE INDEX pages_path ON pages(path, page)")
        db.exec("CREATE VIRTUAL TABLE pages_fts USING fts4(title, body, tokenize=simple)")
        db.exec("PRAGMA user_version = $DOC_INDEX_SCHEMA")
    }

    private val recordColumns = "path,title,kind,fingerprint,stamp,status,pages,ocr_pages,failed_pages,problem,attempts,next_retry,indexed_at,resume_page,extractor"
    private fun record(r: IndexRow) = DocRecord(r.string(0)!!, r.string(1).orEmpty(), r.string(2).orEmpty(), r.string(3).orEmpty(), r.string(4).orEmpty(), DocStatus.of(r.string(5)),
        r.long(6).toInt(), r.long(7).toInt(), r.long(8).toInt(), DocProblem.of(r.string(9)), r.long(10).toInt(), r.long(11), r.long(12), r.long(13).toInt(), r.long(14).toInt())

    fun documents(): List<DocRecord> = db.query("SELECT $recordColumns FROM docs") { record(it) }

    /** One record by its primary key (a full table read per document made a build quadratic). */
    fun document(path: String): DocRecord? = db.query("SELECT $recordColumns FROM docs WHERE path=?", path) { record(it) }.firstOrNull()

    /** Runs [block] as one transaction, so many small documents share one commit. */
    fun <T> batch(block: () -> T): T = db.transaction(block)

    fun putRecord(record: DocRecord) {
        db.exec("INSERT OR REPLACE INTO docs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", record.path, record.title, record.kind, record.fingerprint, record.stamp,
            record.status.id, record.pages, record.ocrPages, record.failedPages, record.problem.id, record.attempts, record.nextRetryAt, record.indexedAt, record.resumePage, record.extractor)
    }

    /** Starts a fresh read of [record]: old pages go, so an edited document never mixes versions. */
    fun begin(record: DocRecord) = db.transaction {
        deletePages(record.path)
        putRecord(record.copy(status = DocStatus.Pending, resumePage = 0, pages = 0, ocrPages = 0, failedPages = 0))
    }

    /** Adds pages and moves the resume point, in one transaction, so a killed process resumes there. */
    fun addPages(path: String, title: String, pages: List<PageEntry>, resumePage: Int) = db.transaction {
        writePages(path, title, pages)
        db.exec("UPDATE docs SET resume_page=? WHERE path=?", resumePage, path)
    }

    /** Replaces one page (a deferred page after text recognition) in its own transaction. */
    fun replacePage(path: String, title: String, entry: PageEntry) = db.transaction { writePages(path, title, listOf(entry)) }

    private fun writePages(path: String, title: String, pages: List<PageEntry>) {
        if (pages.isEmpty()) return
        val foldedTitle = foldPlain(title)
        for (entry in pages) {
            val text = entry.text.take(DOC_MAX_PAGE_CHARS)
            db.exec("DELETE FROM pages_fts WHERE rowid IN (SELECT id FROM pages WHERE path=? AND page=? AND label=?)", path, entry.page, entry.label)
            db.exec("DELETE FROM pages WHERE path=? AND page=? AND label=?", path, entry.page, entry.label)
            db.exec("INSERT INTO pages(path,page,label,source,confidence,problem,text) VALUES(?,?,?,?,?,?,?)", path, entry.page, entry.label, entry.source.id, entry.confidence, entry.problem.id, text)
            val id = db.query("SELECT last_insert_rowid()") { it.long(0) }.first()
            db.exec("INSERT INTO pages_fts(rowid,title,body) VALUES(?,?,?)", id, foldedTitle, foldPlain(text))
        }
    }

    fun finish(path: String, status: DocStatus, problem: DocProblem, now: Long) = db.transaction {
        val counts = db.query("SELECT COUNT(*), SUM(CASE WHEN source IN ('ocr','desktop-ocr') THEN 1 ELSE 0 END), SUM(CASE WHEN $REAL_PROBLEM THEN 1 ELSE 0 END) FROM pages WHERE path=?", path) {
            Triple(it.long(0).toInt(), it.long(1).toInt(), it.long(2).toInt())
        }.first()
        db.exec("UPDATE docs SET status=?, problem=?, pages=?, ocr_pages=?, failed_pages=?, indexed_at=?, attempts=0, next_retry=0, resume_page=0 WHERE path=?",
            status.id, problem.id, counts.first, counts.second, counts.third, now, path)
    }

    /** Records a failed attempt with exponential backoff (1 min, 2, 4 … capped at 6 h). */
    fun fail(path: String, problem: DocProblem, now: Long, retryable: Boolean): Unit = db.transaction {
        val attempts = (document(path)?.attempts ?: 0) + 1
        val wait = if (!retryable) Long.MAX_VALUE / 4 else minOf(6 * 60 * 60_000L, 60_000L shl minOf(attempts - 1, 12))
        db.exec("UPDATE docs SET status=?, problem=?, attempts=?, next_retry=?, indexed_at=? WHERE path=?",
            (if (retryable) DocStatus.Failed else DocStatus.Unsupported).id, problem.id, attempts, now + wait, now, path)
    }

    fun remove(path: String) = db.transaction {
        deletePages(path)
        db.exec("DELETE FROM docs WHERE path=?", path)
        db.exec("DELETE FROM source_cache WHERE path=?", path)
    }

    private fun deletePages(path: String) {
        db.exec("DELETE FROM pages_fts WHERE rowid IN (SELECT id FROM pages WHERE path=?)", path)
        db.exec("DELETE FROM pages WHERE path=?", path)
    }

    /** Pages with a real problem; pages waiting for deferred text recognition do not count. */
    fun problemPages(path: String): Int = db.query("SELECT COUNT(*) FROM pages WHERE path=? AND $REAL_PROBLEM", path) { it.long(0).toInt() }.first()

    /** Pages with a problem, for the status screen: why a document is only partly searchable. */
    fun problems(limit: Int = 200): List<Pair<DocRecord, List<PageEntry>>> {
        val docs = db.query("SELECT $recordColumns FROM docs WHERE status!=? LIMIT ?", DocStatus.Indexed.id, limit) { record(it) }
        return docs.map { doc ->
            doc to db.query("SELECT page,label,source,confidence,problem FROM pages WHERE path=? AND $REAL_PROBLEM ORDER BY page LIMIT 20", doc.path) { r ->
                PageEntry(r.long(0).toInt(), "", PageSource.of(r.string(2)), r.double(3), DocProblem.of(r.string(4)), r.string(1).orEmpty())
            }
        }
    }

    /** Pages waiting for deferred text recognition, grouped by document: (page, label) in page order. */
    fun deferredPages(): Map<String, List<Pair<Int, String>>> {
        val out = LinkedHashMap<String, MutableList<Pair<Int, String>>>()
        db.query("SELECT path,page,label FROM pages WHERE problem=? ORDER BY path,page", DocProblem.OcrDeferred.id) { r ->
            out.getOrPut(r.string(0)!!) { mutableListOf() } += r.long(1).toInt() to r.string(2).orEmpty()
        }
        return out
    }

    /** Worksheet ids of notes as last read (see [SourceCacheEntry]). */
    fun sourceCache(): Map<String, SourceCacheEntry> {
        val out = HashMap<String, SourceCacheEntry>()
        db.query("SELECT path,stamp,worksheets FROM source_cache") { r ->
            out[r.string(0)!!] = SourceCacheEntry(r.string(1).orEmpty(), r.string(2).orEmpty().split(',').filter { it.isNotEmpty() })
        }
        return out
    }

    /** Stores changed cache entries and drops those of notes that are gone, in one transaction. */
    fun updateSourceCache(changed: Map<String, SourceCacheEntry>, gone: Collection<String>) {
        if (changed.isEmpty() && gone.isEmpty()) return
        db.transaction {
            for ((path, entry) in changed) db.exec("INSERT OR REPLACE INTO source_cache VALUES(?,?,?)", path, entry.stamp, entry.worksheets.joinToString(","))
            for (path in gone) db.exec("DELETE FROM source_cache WHERE path=?", path)
        }
    }

    fun pageText(path: String, page: Int, label: String = ""): String? =
        db.query("SELECT text FROM pages WHERE path=? AND page=? AND label=?", path, page, label) { it.string(0) }.firstOrNull()

    fun stats(): DocIndexStats {
        val byStatus = HashMap<String, Int>()
        db.query("SELECT status, COUNT(*) FROM docs GROUP BY status") { byStatus[it.string(0).orEmpty()] = it.long(1).toInt() }
        val pages = db.query("SELECT COUNT(*), SUM(CASE WHEN source IN ('ocr','desktop-ocr') THEN 1 ELSE 0 END), SUM(CASE WHEN problem='ocr-deferred' THEN 1 ELSE 0 END) FROM pages") {
            Triple(it.long(0).toInt(), it.long(1).toInt(), it.long(2).toInt())
        }.first()
        return DocIndexStats(byStatus.values.sum(), pages.first, pages.second, byStatus[DocStatus.Failed.id] ?: 0, byStatus[DocStatus.Unsupported.id] ?: 0,
            byStatus[DocStatus.Pending.id] ?: 0, pages.third)
    }

    /**
     * Ranked page hits. At most [candidates] FTS rows are scored, so a common word in a huge
     * library stays bounded. Identical page text in several files (duplicates) shows once.
     */
    fun search(query: DocQuery, limit: Int = 50, candidates: Int = 400): List<DocHit> {
        if (query.isEmpty) return emptyList()
        val match = ftsMatch(query)
        if (match.isBlank()) return emptyList()
        val rows = db.query("""SELECT p.path, d.title, d.kind, p.page, p.label, p.source, p.confidence, p.text, f.body, f.title
            FROM pages_fts f JOIN pages p ON p.id = f.rowid JOIN docs d ON d.path = p.path
            WHERE pages_fts MATCH ? LIMIT ?""", match, candidates) { r ->
            Row(r.string(0)!!, r.string(1).orEmpty(), r.string(2).orEmpty(), r.long(3).toInt(), r.string(4).orEmpty(), PageSource.of(r.string(5)), r.double(6), r.string(7).orEmpty(), r.string(8).orEmpty(), r.string(9).orEmpty())
        }
        val documents = maxOf(1, db.query("SELECT COUNT(*) FROM pages") { it.long(0).toInt() }.first())
        val df = query.terms.associateWith { term -> rows.count { row -> row.body.split(' ').any { it.startsWith(term) } } }
        val scored = rows.map { row -> row to scorePage(row.body, row.foldedTitle, query.terms, row.source, row.confidence, documents, df) }
            .sortedWith(compareByDescending<Pair<Row, Double>> { it.second }.thenBy { it.first.title }.thenBy { it.first.page })
        val seen = LinkedHashMap<String, Pair<Row, Double>>()
        val dupes = HashMap<String, Int>()
        for ((row, score) in scored) {
            // Same text in another file is a duplicate; the same text twice in one file is not.
            var key = row.body.hashCode().toString() + ":" + row.body.length
            if (seen[key]?.first?.path == row.path) key += ":" + row.path + ":" + row.page + ":" + row.label
            if (key in seen) dupes[key] = (dupes[key] ?: 0) + 1 else seen[key] = row to score
        }
        return seen.entries.take(limit).map { (key, value) ->
            val (row, score) = value
            DocHit(row.path, row.title, row.kind, row.page, row.label, buildSnippet(row.text, query.terms), row.source, row.confidence, score, dupes[key] ?: 0)
        }
    }

    private class Row(val path: String, val title: String, val kind: String, val page: Int, val label: String, val source: PageSource, val confidence: Double, val text: String, val body: String, val foldedTitle: String)
}
