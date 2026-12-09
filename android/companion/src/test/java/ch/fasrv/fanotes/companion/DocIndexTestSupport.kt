package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultNode
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Counts write statements and commits, and refuses any use after close (a write to a wiped index is a bug). */
class CountingDb(private val inner: IndexDb) : IndexDb {
    val writes = AtomicInteger()
    val commits = AtomicInteger()
    @Volatile var closed = false
    @Volatile var usedAfterClose = 0
    private val depth = ThreadLocal.withInitial { 0 }
    private fun check() { if (closed) { usedAfterClose++; throw IllegalStateException("closed") } }
    override fun exec(sql: String, vararg args: Any?) {
        check()
        val verb = sql.trimStart().substringBefore(' ').uppercase()
        if (verb == "INSERT" || verb == "UPDATE" || verb == "DELETE") writes.incrementAndGet()
        inner.exec(sql, *args)
    }
    override fun <T> query(sql: String, vararg args: Any?, row: (IndexRow) -> T): List<T> { check(); return inner.query(sql, *args, row = row) }
    override fun <T> transaction(block: () -> T): T {
        check()
        depth.set(depth.get() + 1)
        try {
            return inner.transaction(block).also { if (depth.get() == 1) commits.incrementAndGet() }
        } finally { depth.set(depth.get() - 1) }
    }
    override fun close() { closed = true; inner.close() }
}

/** JDBC SQLite configured like [AndroidIndexDb] on the phone: WAL, synchronous=NORMAL. */
fun phoneLikeDb(file: File): IndexDb = JdbcIndexDb(file).also {
    it.query("PRAGMA journal_mode=WAL") { r -> r.string(0) }
    it.exec("PRAGMA synchronous=NORMAL")
}

/** A synthetic vault: notes in 20 folders (every tenth with a worksheet), text PDFs and image-only scans. */
object BenchVault {
    private val words = listOf("Energie", "Impuls", "Gleichung", "Funktion", "Ableitung", "Integral", "Zelle", "Enzym", "Gedicht", "Epoche", "Vokabel", "Grammatik", "Säure", "Base", "Molekül", "Strömung", "Spannung", "Widerstand", "Größe", "Übung")

    fun text(seed: Int, count: Int): String {
        val random = java.util.Random(seed.toLong())
        return (1..count).joinToString(" ") { words[random.nextInt(words.size)] }
    }

    fun build(root: File, notes: Int = 2000, pdfs: Int = 200, scans: Int = 5) {
        root.mkdirs()
        val base = 1_700_000_000_000L
        for (n in 0 until notes) {
            val folder = File(root, "Fach ${n % 20}").apply { mkdirs() }
            val body = StringBuilder("# Notiz $n\n\n").append(text(n, 220)).append(" Marke$n\n")
            if (n % 10 == 0) {
                body.append("\n<!-- fanotes-worksheet:ws$n -->\n")
                val ws = File(root, ".fanotes/worksheets").apply { mkdirs() }
                File(ws, "ws$n.json").writeText("""{"textBoxes":[{"text":"Arbeitsblatt $n"}]}""")
                File(ws, "ws$n.png").writeBytes(ByteArray(512) { it.toByte() })
            }
            File(folder, "Notiz $n.md").apply { writeText(body.toString()); setLastModified(base + n * 1000L) }
        }
        for (n in 0 until pdfs + scans) {
            val folder = File(root, "PDF ${n % 10}").apply { mkdirs() }
            File(folder, (if (n < pdfs) "Skript $n" else "Scan $n") + ".pdf").apply { writeBytes(ByteArray(4096) { (it * n).toByte() }); setLastModified(base + n * 777L) }
        }
    }

    fun touch(root: File, path: String, extra: String) {
        val file = File(root, path)
        file.appendText("\n$extra\n")
        file.setLastModified(file.lastModified() + 60_000)
    }
}

/**
 * Notes read through the real [NoteStore]; a PDF named `Skript*` has 8 text pages, `Scan*` 6 image pages whose
 * text recognition is deferred and then done by a fake engine ([ocrMs] per page). [gate] can hold a read.
 */
class BenchExtractor(private val store: NoteStore, private val ocrMs: Long = 20) : DocExtractor {
    val opened = AtomicInteger()
    val ocrPages = AtomicInteger()
    @Volatile var holdAt: String? = null
    val reached = CountDownLatch(1)
    val release = CountDownLatch(1)
    @Volatile var onMainThread = 0

    override fun open(source: DocSource): ExtractionSession {
        opened.incrementAndGet()
        if (android.os.Looper.getMainLooper()?.thread === Thread.currentThread()) onMainThread++
        if (source.path == holdAt) { reached.countDown(); release.await(20, TimeUnit.SECONDS) }
        if (source.kind == DOC_KIND_NOTE) {
            val note = store.peekNote(source.path)
            return object : ExtractionSession {
                override val pageCount = 1
                override fun page(index: Int) = PageEntry(1, searchableNoteText(note.markdown), PageSource.Markdown)
                override fun close() = Unit
            }
        }
        val scan = source.path.substringAfterLast('/').startsWith("Scan")
        val seed = source.path.hashCode()
        return object : ExtractionSession {
            override val pageCount = if (scan) 6 else 8
            override fun page(index: Int): PageEntry =
                if (!scan) PageEntry(index + 1, BenchVault.text(seed + index, 300), PageSource.TextLayer)
                else PageEntry(index + 1, "", PageSource.None, 1.0, DocProblem.OcrDeferred)
            override fun recognize(page: Int, label: String): PageEntry? {
                ocrPages.incrementAndGet()
                if (ocrMs > 0) Thread.sleep(ocrMs)
                return PageEntry(page, "Gescannt Fotosynthese$page " + BenchVault.text(seed + page, 120), PageSource.Ocr, 0.8)
            }
            override fun close() = Unit
        }
    }
}

/** The app side of [DocSearchService] over a real vault directory. */
class FakeHost(val root: File) : DocIndexHost {
    val vault = DirectoryVault(root.toPath())
    val store = NoteStore(vault)
    var extractor = BenchExtractor(store)
    @Volatile var account: String? = "account-a"
    @Volatile override var inForeground = false
    @Volatile var power = PowerState(charging = false, batteryLow = false, powerSave = false)
    val scans = AtomicInteger()
    val textReads = AtomicInteger()
    override fun accountId() = account
    override fun scan(): Pair<List<ch.fasrv.fanotes.vault.VaultEntry>, List<VaultNode>> {
        scans.incrementAndGet()
        return vault.walkFiles() to flattenNotes(store.tree())
    }
    override fun readText(path: String): String? { textReads.incrementAndGet(); return File(root, path).takeIf { it.isFile }?.readText() }
    override fun noteTitle(node: VaultNode) = node.name
    override fun extractor(ocr: () -> OcrEngine?): DocExtractor = extractor
    override fun openOcr(): OcrEngine? = null
    override fun power() = power
    override fun syncBusy() = false
}
