package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.*
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.*
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.TestInstance
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.assertEquals
import kotlin.test.Test

/** A PDF and a text note of one name: a word typed in the note must not give it the PDF's ink when the notes become `.fanote`. */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class PdfInkConversionTest {
    private lateinit var driver: DesktopDriver
    private lateinit var temp: Path
    private var n = 0
    private val now = "2026-12-28T08:00:00.000Z"
    private val pw = "korrektes Pferd Batterie Äpfel"
    private val pdf = "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray()
    @BeforeAll fun up() {
        // As the other tests with the real server: skipped where it cannot run, red where it has to.
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cannot run: $missing")
        assumeTrue(missing == null, "skipped: $missing")
        temp = Files.createTempDirectory("pdf-ink-conversion"); driver = DesktopDriver.start()
    }
    @AfterAll fun down() { if (::driver.isInitialized) driver.close(); if (::temp.isInitialized) temp.toFile().deleteRecursively() }

    private fun famd(text: String, ids: Collection<String>, layout: Boolean = false, frame: Boolean = false): ByteArray {
        val payload = emptyFamdPayload(now)
        val pin = if (layout) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""
        payload.fields["ink"] = parseJson("""{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"$pin,"strokes":[${ids.joinToString(",") { """{"id":"$it","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}""" }}]}""")
        if (frame) payload.fields["pdfFrame"] = parseJson("2")
        return serializeFamd(text, payload).encodeToByteArray()
    }
    private inner class W {
        private val user = "ada.c${++n}${System.nanoTime() % 100000}"
        init { Desktop(driver, "L$n", "linux").also { it.createAccount(user, pw); it.setVaultSync(true) } }
        private fun dev(x: String) = AndroidDevice(driver.origin, "$x$n", "android", temp.resolve("$x$n${System.nanoTime()}"), mergeBases = true).also { it.login(user, pw) }
        val a = dev("A"); val b = dev("B")
        fun store(d: AndroidDevice, io: VaultIo = d.vault) = NoteStore(io, changes = object : NoteChanges {
            override fun going(paths: List<String>) { d.engine.goingFrom(paths) }
            override fun gone(paths: List<String>) { d.engine.goneHere(paths) }
            override fun stayed(paths: List<String>) { d.engine.stayedHere(paths) }
        })
        fun settle(times: Int = 3) { repeat(times) { a.engine.notifyLocalChange(); a.sync(); b.engine.notifyLocalChange(); b.sync() } }
        private fun ids(b: ByteArray) = Regex("\"id\":\"([np][0-9]+)\"").findAll(parseFamd(b.decodeToString()).payload?.obj("ink")?.let { serializeFamd("", emptyFamdPayload(now).also { q -> q.fields["ink"] = it }) } ?: "").map { it.groupValues[1] }.toSortedSet().toList()
        fun ink(d: AndroidDevice, all: Boolean = false): Map<String, List<String>> = d.vault.walkFiles().map { it.path }.sorted().filter { (all || !it.startsWith(".fanotes/")) && !it.endsWith(".keep") }.associateWith { p ->
            when {
                p.endsWith(".famd") -> ids(d.vault.read(p)!!)
                p.endsWith(".fanote") -> openVaultFanote(d.vault, p)?.use { x -> listOf("${x.kind}") + if (ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD in x.names) ids(x.read(ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD)) else emptyList() } ?: listOf("UNREADABLE")
                else -> emptyList()
            }
        }
        fun start(f: ByteArray, typed: Boolean, text: String = "# Made-up text\n", unsynced: ByteArray? = null) {
            a.vault.write("X.pdf", pdf); a.vault.write("X.famd", f); a.vault.write("X.md", text.toByteArray()); settle()
            if (unsynced != null) a.vault.write("X.famd", unsynced)
            if (typed) { val s = store(a); val note = s.readNote("X.md"); s.save(note, note.document, "# Made-up text more\n", now, guardDisk = true); if (unsynced == null) settle() }
        }
        /** The apps' conversion: the account first, then the vault of A, then both sync. */
        fun convert() {
            a.convertAccount(); kotlinx.coroutines.runBlocking { b.engine.recheckFanoteState() }
            migrate()
        }
        fun migrate() {
            FanoteMigration(a.vault, temp.resolve("work$n").toFile().apply { mkdirs() }, ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.2", "android"), busyWaitMs = 0, hooks = syncHooksFor(a.engine)).run()
        }
        fun close() { a.close(); b.close() }
    }
    private class Kind(val name: String, val layout: Boolean, val frame: Boolean)
    private val kinds = listOf(Kind("pdfFrame", true, true), Kind("pdfLayout", true, false), Kind("no record", false, false))
    private fun start(k: Kind) = famd("<!-- fanotes-ink:ink-p -->\n", listOf("p1"), k.layout, k.frame)
    /** Where the ink of [k] is after the conversion: at the PDF, or, where nothing says that it was made on one, all files of the name wait. */
    private fun kept(k: Kind, vararg ids: String) = if (k.layout) listOf(listOf("PDF", *ids)) else listOf(listOf(*ids))
    /** Red on beta 8 (6d5128afb): the conversion gives the ink to the note. The PDF keeps its ink on both devices. */
    @Test fun aTypedWordDoesNotTakeThePdfsInkInTheConversion() {
        val bad = kinds.mapNotNull { k ->
            val w = W()
            try {
                w.start(start(k), typed = true); w.convert(); w.settle()
                listOf(w.a, w.b).map { d -> w.ink(d).values.filter { "p1" in it } }.takeIf { it != listOf(kept(k, "p1"), kept(k, "p1")) }?.let { "${k.name}: $it" }
            } finally { w.close() }
        }
        assertEquals(emptyList(), bad)
    }

    /** A stroke on the PDF that no other device has yet, then the word, then the conversion: every stroke is at the PDF on both. */
    @Test fun strokesNotSyncedYetStayWithThePdfInTheConversion() {
        val bad = kinds.mapNotNull { k ->
            val w = W()
            try {
                w.start(start(k), typed = true, unsynced = famd("<!-- fanotes-ink:ink-p -->\n", listOf("p1", "p2"), k.layout, k.frame)); w.convert(); w.settle()
                listOf(w.a, w.b).map { d -> w.ink(d).values.filter { "p1" in it || "p2" in it } }.takeIf { it != listOf(kept(k, "p1", "p2"), kept(k, "p1", "p2")) }?.let { "${k.name}: $it" }
            } finally { w.close() }
        }
        assertEquals(emptyList(), bad)
    }

    /** An older version typed the note's text and ink line into the PDF's file already: nothing of the name is converted, on both devices. */
    @Test fun aFileTypedOverByAnOlderVersionWaitsInTheConversion() {
        val text = "# Made-up text\n<!-- fanotes-ink:ink-n -->\n"
        for (k in kinds.filter { it.layout }) {
            val w = W()
            try {
                val file = famd(text, listOf("p1"), k.layout, k.frame)
                w.start(file, typed = false, text = text); w.convert(); w.settle()
                for (d in listOf(w.a, w.b)) {
                    assertEquals(mapOf("X.famd" to listOf("p1"), "X.md" to emptyList(), "X.pdf" to emptyList()), w.ink(d).filterKeys { it.startsWith("X") }, k.name)
                    assertEquals(file.toList(), d.vault.read("X.famd")!!.toList(), k.name)
                }
            } finally { w.close() }
        }
    }

    /** The note and the PDF's file are here before the PDF, which nothing names yet. It comes after the word, before or after the conversion. */
    @Test fun aPdfThatArrivesLastHasItsInk() {
        val bad = kinds.filter { it.layout }.flatMap { k -> listOf(true, false).mapNotNull { pdfFirst ->
            val w = W()
            try {
                w.a.vault.write("X.famd", start(k)); w.a.vault.write("X.md", "# Made-up text\n".toByteArray()); w.settle()
                val s = w.store(w.a); val note = s.readNote("X.md"); s.save(note, note.document, "# Made-up text more\n", now, guardDisk = true); w.settle()
                if (pdfFirst) { w.b.vault.write("X.pdf", pdf); w.settle() }
                w.convert(); w.settle()
                if (!pdfFirst) {
                    val early = listOf(w.a, w.b).map { d -> w.ink(d).filterValues { "p1" in it } }
                    if (early != listOf(mapOf("X.famd" to listOf("p1")), mapOf("X.famd" to listOf("p1")))) return@mapNotNull "${k.name}, before the PDF: $early"
                    w.b.vault.write("X.pdf", pdf); w.settle(); w.migrate(); w.settle()
                }
                listOf(w.a, w.b).map { d -> w.ink(d).values.filter { "p1" in it } }.takeIf { it != listOf(listOf(listOf("PDF", "p1")), listOf(listOf("PDF", "p1"))) }?.let { "${k.name}, PDF first $pdfFirst: $it" }
            } finally { w.close() }
        } }
        assertEquals(emptyList(), bad)
    }

    /** A text note brought back alone, whose file was once drawn on through a PDF: it claims the ink and keeps it. */
    @Test fun aNoteThatClaimsItsInkKeepsItWithoutAPdf() {
        val text = "# Made-up text\n<!-- fanotes-ink:ink-n -->\n"
        for (k in kinds) {
            val w = W()
            try {
                w.a.vault.write("X.famd", famd(text, listOf("n1"), k.layout, k.frame)); w.a.vault.write("X.md", text.toByteArray()); w.settle()
                val s = w.store(w.a); val note = s.readNote("X.md"); s.save(note, note.document, "# More\n<!-- fanotes-ink:ink-n -->\n", now, guardDisk = true); w.settle()
                w.convert(); w.settle()
                for (d in listOf(w.a, w.b)) assertEquals(listOf(listOf("MARKDOWN", "n1")), w.ink(d).values.filter { "n1" in it }, k.name)
            } finally { w.close() }
        }
    }
}
