package ch.fasrv.fanotes.audit

import ch.fasrv.fanotes.audit.AuditJournal.Level.ERROR
import ch.fasrv.fanotes.audit.AuditJournal.Level.INFO
import ch.fasrv.fanotes.audit.AuditJournal.Level.WARN
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.zip.GZIPInputStream
import java.util.zip.ZipInputStream
import kotlin.io.path.createTempDirectory
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AuditJournalTest {
    private val folder = createTempDirectory("audit").toFile()
    private val place = File(folder, "journal")
    private var day = LocalDate.of(2026, 12, 22)
    private var mono = 0L
    private val open = AuditJournal.Limits(freeBytes = 0)
    private fun journal(limits: AuditJournal.Limits = open, secrets: () -> Collection<String?> = { emptyList() }) =
        AuditJournal(folder, secrets, limits, now = { day.atTime(12, 0).toInstant(ZoneOffset.UTC).toEpochMilli() }, mono = { mono }, zone = { ZoneOffset.UTC })

    private fun names() = place.list().orEmpty().sorted()
    private fun text(file: File) = (if (file.name.endsWith(".gz")) GZIPInputStream(file.inputStream()) else file.inputStream()).use { it.readBytes().decodeToString() }
    private fun lines() = names().flatMap { text(File(place, it)).split('\n').filter(String::isNotEmpty) }.map { parseJson(it) as JsonValue.Obj }
    private fun JsonValue.Obj.word() = "${string("a")}.${string("e")}"
    private fun threads() = Thread.getAllStackTraces().keys.count { it.name == "audit-journal" }

    @Test fun nothingHappensBeforeTheFirstEvent() {
        val before = threads()
        journal()
        assertNull(folder.list()?.firstOrNull())
        assertEquals(before, threads())
    }

    @Test fun anEventIsOnTheDiskAfterTheWaitAndAnErrorAtOnce() {
        val journal = journal(open.copy(flushMs = 300))
        journal.record(INFO, "app", "start")
        assertFalse(place.exists())
        val until = System.nanoTime() + 10_000_000_000
        while (names().isEmpty() && System.nanoTime() < until) Thread.sleep(10)
        while (lines().isEmpty() && System.nanoTime() < until) Thread.sleep(10)
        assertEquals(listOf("app.start"), lines().map { it.word() })
        val slow = AuditJournal(createTempDirectory("audit").toFile(), limits = open.copy(flushMs = 3_600_000))
        slow.record(INFO, "app", "start")
        slow.record(ERROR, "app", "crash", error = IllegalStateException("x"))
        while (slow.status().files == 0 && System.nanoTime() < until) Thread.sleep(10)
        assertEquals(1, slow.status().files)
    }

    @Test fun theThreadEndsWhenThereIsNothingToDo() {
        val journal = journal()
        journal.record(INFO, "app", "start")
        journal.flush()
        assertTrue(threads() > 0)
        val until = System.nanoTime() + 30_000_000_000
        while (threads() > 0 && System.nanoTime() < until) Thread.sleep(50)
        assertEquals(0, threads())
        journal.record(INFO, "app", "again")
        journal.flush()
        assertEquals(2, lines().size)
    }

    @Test fun nothingOfTheOwnerIsInTheFiles() {
        val held = "ein Satz den nur die App kennt"
        val journal = journal(secrets = { listOf(held) })
        journal.record(WARN, "sync", "message", note = "Geheim/Tagebuch.fanote", details = mapOf("msg" to "„Tagebuch“ fehlt in /storage/emulated/0/Geheim: $held", "at" to "primary:Geheim/Mein Tagebuch", "ok" to true))
        journal.record(ERROR, "save", "failed", error = java.io.FileNotFoundException("/storage/emulated/0/Geheim/Tagebuch.fanote (ENOENT) $held"))
        journal.flush()
        val all = names().joinToString { text(File(place, it)) }
        for (word in listOf("Geheim", "Tagebuch", "Satz", "emulated", "ENOENT")) assertFalse(all.contains(word, ignoreCase = true), "$word in $all")
        val (first, second) = lines()
        assertTrue(first.string("n")!!.matches(Regex("n-[0-9a-f]{12}")))
        assertEquals("… fehlt in [path]", first.obj("d")!!.string("msg"))
        assertEquals("[path]", first.obj("d")!!.string("at"))
        assertEquals(listOf("NotFoundError", "NOT_FOUND"), listOf(second.obj("d")!!.string("type"), second.string("c")))
        assertTrue((second.obj("d")!!.array("at")!!.items.first() as JsonValue.Str).value.startsWith("audit.AuditJournalTest:"))
    }

    @Test fun offWritesNothingAndStaysOff() {
        val journal = journal()
        journal.record(INFO, "app", "start")
        journal.setOn(false)
        journal.record(ERROR, "app", "crash")
        journal.flush()
        assertEquals(listOf("app.start", "audit.journal-off"), lines().map { it.word() })
        val next = journal()
        next.record(ERROR, "app", "start")
        next.flush()
        assertFalse(next.status().on)
        assertEquals(2, lines().size)
        next.setOn(true)
        next.record(INFO, "app", "later")
        next.flush()
        assertEquals(listOf("audit.journal-on", "app.later"), lines().drop(2).map { it.word() })
        File(folder, "choice.json").writeText("{")
        assertFalse(journal().status().on, "a choice that cannot be read may have said off")
    }

    @Test fun clearLeavesNothingAndMakesANewKey() {
        val journal = journal()
        journal.record(INFO, "save", "done", note = "a.md")
        journal.flush()
        val before = lines().single().string("n")
        val key = File(folder, "key").readText()
        assertTrue(journal.clear())
        journal.record(INFO, "save", "done", note = "a.md")
        journal.flush()
        assertEquals(listOf("audit.journal-cleared", "save.done"), lines().map { it.word() })
        assertTrue(before != lines().last().string("n") && key != File(folder, "key").readText())
        assertEquals(listOf("journal", "key"), folder.list()!!.sorted())
    }

    @Test fun theFilesStayBounded() {
        val journal = journal(open.copy(fileBytes = 4000, totalBytes = 12_000, perSecond = 1_000_000, perHour = 1_000_000))
        repeat(60) { round ->
            repeat(20) { journal.record(INFO, "app", "tick", details = mapOf("round" to round, "text" to "wort ".repeat(30))) }
            journal.flush()
        }
        assertTrue(File(place, names().first()).length() < 4000)
        day = day.plusDays(1)
        journal.record(INFO, "app", "next-day")
        journal.flush()
        val size = place.listFiles()!!.sumOf { it.length() }
        assertTrue(size <= 12_000, "$size")
        assertEquals("app.next-day", lines().last().word())
        assertEquals(1, names().count { it.endsWith(".jsonl") }, "only the file of now is not packed")
    }

    @Test fun oldFilesGoAfterASecondLookAWeekLater() {
        val journal = journal()
        fun at(date: LocalDate) { day = date; journal.record(INFO, "app", "start"); journal.flush() }
        at(LocalDate.of(2026, 10, 1))
        // A clock that is a year ahead for one start, and then right again.
        at(LocalDate.of(2027, 12, 1))
        assertEquals(2, names().size)
        at(LocalDate.of(2026, 10, 2))
        assertEquals(3, names().size)
        at(LocalDate.of(2026, 11, 20))
        assertTrue(names().any { it.startsWith("2026-10-01") })
        at(LocalDate.of(2026, 11, 28))
        assertEquals(listOf("2026-11-20-1.jsonl.gz", "2026-11-28-1.jsonl", "2027-12-01-1.jsonl.gz"), names())
    }

    @Test fun aFloodIsCountedAndNotWritten() {
        val journal = journal(open.copy(perSecond = 5))
        repeat(50) { journal.record(INFO, "app", "tick") }
        mono = 1500
        journal.record(INFO, "app", "other")
        journal.flush()
        val last = lines().last()
        assertEquals(listOf("audit.skipped", "app.tick", 45.0), listOf(last.word(), last.obj("d")!!.string("event"), last.obj("d")!!.double("count")))
        assertEquals(7, lines().size)
    }

    @Test fun aDiskThatIsFullCostsLinesAndNothingElse() {
        val full = journal(open.copy(freeBytes = Long.MAX_VALUE, waiting = 10))
        repeat(30) { full.record(ERROR, "app", "tick", details = mapOf("n" to it)) }
        full.flush()
        assertEquals("low-space", full.status().failure)
        assertEquals(emptyList(), names())
        // Something in the way of the folder: the same, and it goes on when it is gone.
        assertTrue(place.deleteRecursively())
        place.writeText("in the way")
        val journal = journal()
        journal.record(INFO, "app", "start")
        journal.flush()
        assertEquals("not-written", journal.status().failure)
        place.delete()
        journal.record(INFO, "app", "too-early")
        journal.flush()
        assertFalse(place.exists())
        mono = 61_000
        journal.record(INFO, "app", "later")
        journal.flush()
        assertEquals(listOf("app.start", "app.too-early", "app.later"), lines().map { it.word() })
        assertNull(journal.status().failure)
    }

    @Test fun twoStartsNeverShareAFile() {
        repeat(3) { val journal = journal(); journal.record(INFO, "app", "start"); journal.flush() }
        assertEquals(3, names().size)
        assertEquals(3, lines().map { it.string("s") }.toSet().size)
    }

    @Test fun recordingCostsTheCallerNothing() {
        val journal = journal(open.copy(perSecond = 1_000_000, perHour = 10_000_000))
        val details = mapOf("msg" to "„Tagebuch“ fehlt in /storage/emulated/0/Geheim")
        repeat(20_000) { journal.record(INFO, "sync", "message", "a.md", 1.0, details = details) }
        val from = System.nanoTime()
        repeat(10_000) { journal.record(INFO, "sync", "message", "a.md", 1.0, details = details) }
        val each = (System.nanoTime() - from) / 10_000 / 1000.0
        println("audit: $each µs per event for the caller")
        assertTrue(each < 100, "$each µs per event")
    }

    @Test fun hostileTextDoesNotHangThePatterns() {
        val redactor = AuditRedactor({ AuditPseudonyms(ByteArray(32)) })
        val clock = java.lang.management.ManagementFactory.getThreadMXBean()
        // The time grows with the length; a pattern that goes back over the text for every letter takes minutes here.
        for (bad in listOf("a".repeat(200_000), "\"".repeat(100_000), "key ".repeat(50_000), "/a".repeat(100_000), "password".repeat(20_000), "a.".repeat(100_000), "https://".repeat(20_000), "token: ".repeat(20_000), "\u200b".repeat(100_000), "eyJ".repeat(50_000), "-----BEGIN A-----".repeat(5_000))) {
            val from = clock.currentThreadCpuTime
            redactor.text(bad)
            redactor.log(bad)
            val ms = (clock.currentThreadCpuTime - from) / 1_000_000
            assertTrue(ms < 15_000, "${bad.take(10)}: $ms ms")
        }
    }

    @Test fun aLongMessageOfAnErrorIsNotEvenRead() {
        val journal = journal()
        val hostile = object : RuntimeException() { override val message: String get() = error("read") }
        journal.record(ERROR, "app", "crash", error = hostile)
        // Letter by letter with dots took the rules 20 seconds.
        journal.record(ERROR, "app", "crash", error = IllegalStateException("a.".repeat(200_000)))
        val from = System.nanoTime()
        journal.flush()
        assertTrue(System.nanoTime() - from < 5_000_000_000)
        assertEquals(listOf("app.crash", "app.crash"), lines().map { it.word() })
    }

    @Test fun anErrorInOneEventCostsNoOther() {
        var broken = true
        val journal = journal { if (broken) throw LinkageError("synthetic") else emptyList() }
        journal.record(INFO, "app", "start", details = mapOf("count" to 1))
        journal.record(INFO, "app", "ended", details = mapOf("word" to "crash"))
        journal.record(INFO, "window", "shown")
        journal.flush()
        assertEquals(listOf("app.start", "window.shown"), lines().map { it.word() })
        broken = false
        journal.record(INFO, "app", "ended", details = mapOf("word" to "crash"))
        journal.flush()
        assertEquals("app.ended", lines().last().word())
    }

    @Test fun aBundleHoldsTheLinesAndPartsWithoutSecretsOrNames() {
        val secret = "sk-" + "proj-Ab3De6Gh9Jk2Mn5Pq8"
        val journal = journal()
        journal.record(INFO, "save", "done", note = "Geheim/Tagebuch.fanote")
        journal.flush()
        day = day.plusDays(1)
        journal.record(WARN, "app", "later")
        journal.flush()
        // What somebody else wrote into a file of the journal comes out clean or not at all.
        File(place, "2026-12-20-1.jsonl").writeText("{\"t\":1,\"d\":{\"x\":\"$secret\"}}\nno line\n{\"t\":2")
        File(place, "notes.txt").writeText("Tagebuch")
        val out = ByteArrayOutputStream()
        val about = AuditBundle.write(out, journal, jsonObject("version" to jsonString("1.0"), "token" to jsonString("abcd")), mapOf("storage" to jsonObject("notes" to jsonNumber(3.0), "hint" to jsonString("mit $secret"))), names = false, at = 5)
        val entries = ZipInputStream(ByteArrayInputStream(out.toByteArray())).use { zip -> generateSequence { zip.nextEntry }.associate { it.name to zip.readBytes().decodeToString() } }
        assertEquals(listOf("journal/2026-12-20-1.jsonl", "journal/2026-12-22-1.jsonl", "journal/2026-12-23-1.jsonl", "storage.json", "bundle.json"), entries.keys.toList())
        assertFalse(entries.values.any { secret in it || "Tagebuch" in it || "abcd" in it }, entries.toString())
        assertEquals(listOf<Any?>(3.0, 2.0, false, "fanotes-audit"), listOf(about.double("lines"), about.double("dropped"), about.bool("names"), about.string("format")))
        assertEquals("{\"notes\":3,\"hint\":\"mit [secret]\"}", entries["storage.json"])
        assertContentEquals(listOf("save.done"), entries.getValue("journal/2026-12-22-1.jsonl").trim().split('\n').map { (parseJson(it) as JsonValue.Obj).word() })
    }
}
