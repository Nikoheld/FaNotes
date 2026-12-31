package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.VaultEntry
import ch.fasrv.fanotes.vault.VaultNode
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.nio.file.Files

/** The cheap and the OCR tier of the runner, group commits, and the source scan (pure, JVM). */
class DocIndexTiersTest {
    private lateinit var dir: File
    private lateinit var db: CountingDb
    private lateinit var index: DocIndex
    private var clock = 5_000_000L

    @Before fun open() {
        dir = Files.createTempDirectory("kanti-tiers").toFile()
        db = CountingDb(phoneLikeDb(File(dir, "index.db"))); index = DocIndex(db)
    }
    @After fun close() { db.close(); dir.deleteRecursively() }

    private fun source(path: String, fp: String = "1", kind: String = DOC_KIND_PDF, modified: Long = 0) =
        DocSource(path, path.substringAfterLast('/').substringBeforeLast('.'), kind, fp, modified)

    /** Text pages are read at once; image pages (null) come back deferred and are recognised only by the OCR tier. */
    private class TierExtractor(val docs: Map<String, List<String?>>, val ocr: (String, Int) -> String? = { p, n -> "Erkannt $p Seite $n Fotosynthese" }) : DocExtractor {
        var opened = 0
        val recognized = mutableListOf<Pair<String, Int>>()
        override fun open(source: DocSource): ExtractionSession {
            opened++
            val pages = docs.getValue(source.path)
            return object : ExtractionSession {
                override val pageCount = pages.size
                override fun page(index: Int) = pages[index]?.let { PageEntry(index + 1, it, PageSource.TextLayer) }
                    ?: PageEntry(index + 1, "", PageSource.None, 1.0, DocProblem.OcrDeferred)
                override fun recognize(page: Int, label: String): PageEntry? {
                    recognized += source.path to page
                    return ocr(source.path, page)?.let { PageEntry(page, it, PageSource.Ocr, 0.8) }
                }
                override fun close() = Unit
            }
        }
    }

    private fun hits(q: String) = index.search(parseDocQuery(q))

    @Test fun cheapTierDefersOcrAndTheOcrTierFillsItInPerPageNewestFirst() = runBlocking {
        val extractor = TierExtractor(mapOf(
            "Alt.pdf" to listOf("Erste Seite mit genug Text über Mechanik.", null),
            "Neu.pdf" to listOf(null, null, "Dritte Seite mit genug Text über Optik."),
        ))
        val sources = listOf(source("Alt.pdf", modified = 1), source("Neu.pdf", modified = 9))
        val runner = DocIndexRunner(index, extractor, { clock })
        val cheap = runner.run(sources)
        assertFalse(cheap.cancelled)
        assertTrue("cheap tier never recognises", extractor.recognized.isEmpty())
        assertEquals("text is searchable before any OCR", 1, hits("mechanik").size)
        assertEquals(3, index.stats().ocrWaiting)
        assertEquals("waiting pages are no failure", DocStatus.Indexed, index.document("Neu.pdf")!!.status)
        assertTrue("and not listed as problems", index.problems().isEmpty())

        // The OCR tier stops after one page (charger unplugged) and resumes with the next page, newest document first.
        var allowed = 2 // the document check, then one page
        val first = runner.recognizeDeferred(sources, keepGoing = { allowed-- > 0 })
        assertTrue(first.cancelled)
        assertEquals(listOf("Neu.pdf" to 1), extractor.recognized)
        assertEquals(2, index.stats().ocrWaiting)
        val second = runner.recognizeDeferred(sources)
        assertFalse(second.cancelled)
        assertEquals(listOf("Neu.pdf" to 1, "Neu.pdf" to 2, "Alt.pdf" to 2), extractor.recognized)
        assertEquals(0, index.stats().ocrWaiting)
        assertEquals(3, index.stats().ocrPages)
        assertEquals("one hit per recognised page", 3, hits("fotosynthese").size)
        assertEquals("page of the recognised text", 2, hits("erkannt alt seite").single().page)
    }

    @Test fun ocrThatFindsNothingIsRecordedOnceNotRetriedForever() = runBlocking {
        val extractor = TierExtractor(mapOf("Leer.pdf" to listOf(null)), ocr = { _, _ -> null })
        val runner = DocIndexRunner(index, extractor, { clock })
        runner.run(listOf(source("Leer.pdf")))
        runner.recognizeDeferred(listOf(source("Leer.pdf")))
        runner.recognizeDeferred(listOf(source("Leer.pdf")))
        assertEquals(1, extractor.recognized.size)
        assertEquals(0, index.stats().ocrWaiting)
        assertEquals(DocStatus.Partial, index.document("Leer.pdf")!!.status)
        assertEquals(DocProblem.OcrFailed, index.problems().single().second.single().problem)
    }

    @Test fun anEditedDocumentIsReadCheaplyAgainBeforeAnyOcr() = runBlocking {
        val extractor = TierExtractor(mapOf("A.pdf" to listOf(null)))
        val runner = DocIndexRunner(index, extractor, { clock })
        runner.run(listOf(source("A.pdf", "v1")))
        val result = runner.recognizeDeferred(listOf(source("A.pdf", "v2")))
        assertEquals("stale fingerprint: not recognised now", 0, result.pages)
        assertTrue(extractor.recognized.isEmpty())
    }

    @Test fun aPassWithNothingChangedReadsAndWritesNothing() = runBlocking {
        val docs = (1..50).associate { "N$it.md" to listOf<String?>("Notiz $it mit genug Text darin.") }
        val extractor = TierExtractor(docs)
        val sources = docs.keys.map { source(it, kind = DOC_KIND_NOTE) }
        DocIndexRunner(index, extractor, { clock }).run(sources)
        val opened = extractor.opened
        val writes = db.writes.get()
        val commits = db.commits.get()
        val again = DocIndexRunner(index, extractor, { clock }).run(sources)
        assertEquals(0, again.indexed + again.failed + again.removed)
        assertEquals("no document opened", opened, extractor.opened)
        assertEquals("no row written", writes, db.writes.get())
        assertEquals("no commit", commits, db.commits.get())
    }

    @Test fun smallDocumentsShareCommits() = runBlocking {
        val docs = (1..300).associate { "N$it.md" to listOf<String?>("Notiz $it über Chemie und Physik.") }
        DocIndexRunner(index, TierExtractor(docs), { clock }).run(docs.keys.map { source(it, kind = DOC_KIND_NOTE) })
        println("doc-index commits for 300 small notes: ${db.commits.get()}")
        assertTrue("commits ${db.commits.get()}", db.commits.get() < 60)
        assertEquals(300, index.stats().documents)
        assertTrue(hits("chemie").isNotEmpty())
    }

    @Test fun recentDocumentsAreReadFirst() = runBlocking {
        val order = mutableListOf<String>()
        val extractor = DocExtractor { source ->
            order += source.path
            object : ExtractionSession {
                override val pageCount = 1
                override fun page(index: Int) = PageEntry(1, "Text von ${source.path} mit Inhalt", PageSource.Markdown)
                override fun close() = Unit
            }
        }
        DocIndexRunner(index, extractor, { clock }).run(listOf(source("alt.md", kind = DOC_KIND_NOTE, modified = 1), source("neu.md", kind = DOC_KIND_NOTE, modified = 3), source("mittel.md", kind = DOC_KIND_NOTE, modified = 2)))
        assertEquals(listOf("neu.md", "mittel.md", "alt.md"), order)
    }

    @Test fun sourcesKeepTheEarlierFingerprintAndReadOnlyChangedNotes() {
        val files = listOf(
            VaultEntry("Bio/Zelle.md", false, 120, 1000), VaultEntry("Bio/Zelle.famd", false, 900, 1001),
            VaultEntry(".fanotes/worksheets/w1.png", false, 50, 7), VaultEntry(".fanotes/worksheets/w1.json", false, 20, 8),
            VaultEntry("Skript.pdf", false, 4096, 2000),
        )
        val notes = listOf(VaultNode("Zelle", "Bio/Zelle.md", NoteKind.MARKDOWN, 1000), VaultNode("Skript", "Skript.pdf", NoteKind.PDF, 2000))
        var reads = 0
        val cache = HashMap<String, SourceCacheEntry>()
        fun ids(path: String, stamp: String): List<String> =
            cache[path]?.takeIf { it.stamp == stamp }?.worksheets ?: run { reads++; listOf("w1").also { cache[path] = SourceCacheEntry(stamp, it) } }
        val sources = docSources(files, notes, { it.name }, worksheetIds = ::ids)
        // The fingerprint format of earlier versions: an updated app does not read the whole index again.
        assertEquals("120:1000|900:1001|120:1000|50:7/20:8", sources[0].fingerprint)
        assertEquals("4096:2000|-|-|", sources[1].fingerprint)
        assertEquals(DOC_KIND_PDF, sources[1].kind)
        // Beside a text note, a PDF that does not show the handwriting of its name is read again: an older index has its words.
        val twins = files + VaultEntry("Skript.md", false, 9, 3)
        fun pdf(held: Boolean) = docSources(twins, notes, { it.name }, { held }, ::ids)[1].fingerprint
        assertEquals("4096:2000|-|9:3|", pdf(held = false))
        assertEquals("4096:2000|-|9:3||not shown", pdf(held = true))
        docSources(files, notes, { it.name }, worksheetIds = ::ids)
        assertEquals("unchanged note not read again", 1, reads)
        assertEquals(listOf("a1", "b_2"), worksheetIdsIn("x <!-- fanotes-worksheet:a1 --> y <!--fanotes-worksheet:b_2-->"))
    }

    @Test fun sourceCacheIsKeptInTheIndex() {
        index.updateSourceCache(mapOf("A.md" to SourceCacheEntry("1:2", listOf("w1", "w2")), "B.md" to SourceCacheEntry("3:4", emptyList())), emptyList())
        assertEquals(listOf("w1", "w2"), index.sourceCache()["A.md"]!!.worksheets)
        assertEquals(emptyList<String>(), index.sourceCache()["B.md"]!!.worksheets)
        index.updateSourceCache(emptyMap(), listOf("A.md"))
        assertEquals(setOf("B.md"), index.sourceCache().keys)
    }

    @Test fun onlyChangesThatCanAffectTheIndexCount() {
        assertTrue(docIndexRelevant("Bio/Zelle.md"))
        assertTrue(docIndexRelevant("Skript.PDF"))
        assertTrue(docIndexRelevant("A.fanote"))
        assertTrue(docIndexRelevant(".fanotes/worksheets/w1.png"))
        assertTrue(docIndexRelevant(".fanotes/pdf-ocr/abc.json"))
        assertTrue("a folder", docIndexRelevant("Bio"))
        assertFalse(docIndexRelevant(".fanotes/stats/phone.json"))
        assertFalse(docIndexRelevant(".fanotes/desk.json"))
        assertFalse(docIndexRelevant("Bilder/foto.jpg"))
    }
}
