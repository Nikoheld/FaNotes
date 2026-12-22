package ch.fasrv.fanotes.audit

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.SecureRandom
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.concurrent.Callable
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream
import kotlin.math.roundToLong

/** Whether the journal runs for somebody who never touched its switch. The only place that decides this. */
const val JOURNAL_ON_BY_DEFAULT = true

/**
 * What happened in the app, on this device only: one JSON line per event in `<folder>/journal`. The tablet half of
 * `fanotes/electron/audit/journal.cjs`, with the same lines, so the same tools read both. It is never synced or sent, and
 * "Daten senden" neither reads nor controls it. Names, paths and texts never get here: notes are pseudonyms, and every word
 * passes [AuditRedactor].
 *
 * It must not be felt. [record] costs microseconds and only puts the event on a list; everything else (redaction, the disk)
 * happens on a thread of its own, two seconds later. That thread and its timer are started only by an event and end by
 * themselves: without events nothing runs. A full disk or a wrong clock costs lines, never an error.
 *
 * Nothing happens before the first call, so an app that does not use it has no file, no thread and no cost.
 *
 * Line: `{ t: ms, s: start id, q: number, l: level, a: area, e: event, n?: note, ms?, b?: bytes, c?: code, d?: details }`.
 * `q` counts up per start, so a gap shows lost lines. Only the last line of a file can be cut off (the process was killed); a
 * reader skips what it cannot parse.
 *
 * [folder]: private storage of the app that no backup takes, never the vault. [secrets]: see [AuditRedactor].
 */
class AuditJournal(
    private val folder: File,
    secrets: () -> Collection<String?> = { emptyList() },
    private val limits: Limits = Limits(),
    private val now: () -> Long = System::currentTimeMillis,
    private val mono: () -> Long = { System.nanoTime() / 1_000_000 },
    private val zone: () -> ZoneId = ZoneId::systemDefault,
) {
    data class Limits(
        val fileBytes: Long = 1024 * 1024,
        val totalBytes: Long = 8 * 1024 * 1024,
        val days: Long = 30,
        /** Lines of one event: more than this are only counted. */
        val perSecond: Int = 200,
        val perHour: Int = 5000,
        val flushMs: Long = 2000,
        /** Events in memory while nothing can be written; older ones fall off. */
        val waiting: Int = 2000,
        val lineChars: Int = 4096,
        /** With less free space than this the journal leaves the rest to the notes. */
        val freeBytes: Long = 64L * 1024 * 1024,
        val retryMs: Long = 60_000,
        val retryMaxMs: Long = 30 * 60_000,
    )

    enum class Level { ERROR, WARN, INFO }

    /** `on`: null while the choice of the owner is not read yet. `failure`: why nothing is written now. */
    data class Status(val on: Boolean, val bytes: Long, val files: Int, val since: String?, val failure: String?)

    private class Event(val at: Long, val q: Long, val level: Level, val area: String, val event: String, val note: String?, val ms: Double?, val bytes: Long?, val code: String?, val error: Throwable?, val details: Map<String, Any?>)
    private class Share(var second: Long, var hour: Long) { var inSecond = 0; var inHour = 0; var skipped = 0 }
    private class Target(val file: File, val day: LocalDate) { var size = 0L; var cut = false }

    // Shared with the threads that record; guarded by `lock`.
    private val lock = Any()
    private val waiting = ArrayDeque<Event>()
    private val shares = HashMap<String, Share>()
    private var sequence = 0L
    private var armed = false

    @Volatile private var on: Boolean? = null
    @Volatile private var retryAt = Long.MIN_VALUE

    // Only used on the thread of the journal. One thread for all of it, so a deletion never races a write.
    private val start by lazy { hex(4) }
    private val place = File(folder, "journal")
    private val keyFile = File(folder, "key")
    private val choiceFile = File(folder, "choice.json")
    private var target: Target? = null
    private var names: AuditPseudonyms? = null
    private var failures = 0
    private var failure: String? = null
    private var tidied: LocalDate? = null

    private val worker by lazy {
        ScheduledThreadPoolExecutor(1) { run -> Thread(run, "audit-journal").apply { isDaemon = true; priority = Thread.MIN_PRIORITY } }.apply {
            setKeepAliveTime(5, TimeUnit.SECONDS)
            allowCoreThreadTimeOut(true)
        }
    }

    /** For whatever else goes out, a bundle for example. Its pseudonyms need the thread of the journal: use [onOwnThread]. */
    val redactor by lazy { AuditRedactor({ pseudonyms() }, secrets) }

    /**
     * One event, from any thread. [area] and [event]: fixed words of the program. [note]: the path of a note, which becomes a
     * pseudonym. [error]: anything thrown, of which only the class and the places in our own code stay. [details]: fixed words,
     * numbers and switches only, never what a person typed.
     */
    fun record(level: Level, area: String, event: String, note: String? = null, ms: Number? = null, bytes: Long? = null, code: String? = null, error: Throwable? = null, details: Map<String, Any?> = emptyMap(), at: Long? = null) {
        if (on == false || area !in AREAS || !EVENT.matches(event)) return
        val wait = synchronized(lock) {
            if (!allowed("$area.$event")) return
            sequence += 1
            waiting.addLast(Event(at ?: now(), sequence, level, area, event, note, ms?.toDouble(), bytes, code, error, details))
            while (waiting.size > limits.waiting) waiting.removeFirst()
            // After a failure the next event past the pause tries again; no timer waits for it.
            if (mono() < retryAt || (armed && level != Level.ERROR)) return
            armed = true
            if (level == Level.ERROR) 0 else limits.flushMs
        }
        try { worker.schedule(Runnable { write() }, wait, TimeUnit.MILLISECONDS) } catch (_: RuntimeException) { /* the journal never disturbs what it describes */ }
    }

    /** False when this event has had its share of the second or of the hour; it is then only counted. */
    private fun allowed(id: String): Boolean {
        val at = mono()
        val share = shares.getOrPut(id) { Share(at, at) }
        if (at - share.second >= 1000) { share.second = at; share.inSecond = 0 }
        if (at - share.hour >= 3_600_000) { share.hour = at; share.inHour = 0 }
        if (share.inSecond >= limits.perSecond || share.inHour >= limits.perHour) { share.skipped += 1; return false }
        share.inSecond += 1
        share.inHour += 1
        return true
    }

    // ---- lines

    private fun pseudonyms(): AuditPseudonyms? = names ?: try { AuditPseudonyms(readKey()).also { names = it } } catch (_: Exception) { null }

    /** A key that is there but damaged is replaced: old pseudonyms cannot be resolved without it anyway. One that cannot be read is not. */
    private fun readKey(): ByteArray {
        val saved = if (keyFile.exists()) keyFile.readText().trim() else ""
        if (KEY.matches(saved)) return ByteArray(32) { saved.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        val key = ByteArray(32).also { SecureRandom().nextBytes(it) }
        replace(keyFile, key.joinToString("") { "%02x".format(it.toInt() and 0xff) } + "\n")
        return key
    }

    private fun replace(file: File, text: String) {
        file.parentFile?.mkdirs()
        val temporary = File(file.path + ".tmp")
        FileOutputStream(temporary).use { it.write(text.toByteArray()); it.fd.sync() }
        if (!temporary.renameTo(file)) { temporary.delete(); throw IOException("rename") }
    }

    private fun detailOf(value: Any?): JsonValue? = when (value) {
        is Boolean -> jsonBool(value)
        is Number -> value.toDouble().takeIf { it.isFinite() }?.let(::jsonNumber)
        is String -> if (value.isEmpty()) null else jsonString(redactor.log(value))
        is Collection<*> -> JsonValue.Arr(value.take(8).mapNotNullTo(mutableListOf()) { item -> if (item is String) jsonString(redactor.log(item, 120)) else (item as? Number)?.let(::detailOf) })
        else -> null
    }

    private fun lineOf(event: Event): String {
        val details = JsonValue.Obj()
        for ((name, value) in event.details) if (details.fields.size < 16 && DETAIL.matches(name)) details.put(name, detailOf(value))
        var code = event.code
        event.error?.let(redactor::error)?.fields?.forEach { (name, value) -> if (name != "code") details.put(name, value) else if (code == null) code = (value as JsonValue.Str).value }
        val line = jsonObject(
            "t" to number(event.at), "s" to jsonString(start), "q" to number(event.q), "l" to jsonString(event.level.name.lowercase()), "a" to jsonString(event.area), "e" to jsonString(event.event),
            "n" to event.note?.takeIf { it.isNotEmpty() }?.let { jsonString(pseudonyms()?.note(it) ?: "…") },
            "ms" to event.ms?.takeIf { it.isFinite() }?.let { jsonNumber(if (it < 100) (it * 10).roundToLong() / 10.0 else it.roundToLong().toDouble()) },
            "b" to event.bytes?.let(::number),
            "c" to code?.takeIf(CODE::matches)?.let(::jsonString),
            "d" to details.takeIf { it.fields.isNotEmpty() },
        )
        val text = line.stringify()
        return if (text.length <= limits.lineChars) text else line.put("d", jsonObject("cut" to jsonBool(true))).stringify()
    }

    private fun number(value: Long) = jsonNumber(value.toDouble())

    // ---- writing

    private fun write() {
        try {
            if (on == null) on = readChoice()
            val events = synchronized(lock) {
                armed = false
                if (on != true) { waiting.clear(); shares.clear(); return }
                if (mono() < retryAt) return
                for ((id, share) in shares) if (share.skipped > 0 && mono() - share.second >= 1000) {
                    sequence += 1
                    waiting.addLast(Event(now(), sequence, Level.WARN, "audit", "skipped", null, null, null, null, null, mapOf("event" to id, "count" to share.skipped)))
                    share.skipped = 0
                }
                waiting.toList().also { waiting.clear() }
            }
            if (events.isEmpty()) return
            try {
                // Whatever one event does to the rules, an Error too, the others are written.
                append(events.mapNotNull { event -> try { lineOf(event) } catch (_: Throwable) { null } }.joinToString("") { "$it\n" }.toByteArray())
                failure = null
                failures = 0
                retryAt = Long.MIN_VALUE
            } catch (error: Exception) {
                target?.cut = true
                failure = if (error is LowSpace) "low-space" else "not-written"
                retryAt = mono() + minOf(limits.retryMaxMs, limits.retryMs shl minOf(failures, 10))
                failures += 1
                synchronized(lock) { for (event in events.asReversed()) if (waiting.size < limits.waiting) waiting.addFirst(event) }
                return
            }
            if (tidied != today()) tidy()
        } catch (_: Exception) {
            // The journal never disturbs what it describes.
        } catch (_: OutOfMemoryError) {
        }
    }

    private class LowSpace : IOException()

    private fun append(bytes: ByteArray) {
        place.mkdirs()
        if (place.usableSpace < limits.freeBytes) throw LowSpace()
        val into = target?.takeIf { it.day == today() && it.file.exists() && (it.size == 0L || it.size + bytes.size <= limits.fileBytes) } ?: newFile()
        // After a failed write the file may end in half a line: the next one starts on its own.
        FileOutputStream(into.file, true).use { if (into.cut) it.write('\n'.code); it.write(bytes) }
        into.cut = false
        into.size += bytes.size
    }

    private fun today(): LocalDate = Instant.ofEpochMilli(now()).atZone(zone()).toLocalDate()

    /** A new file per start, day and size, never one that exists. */
    private fun newFile(): Target {
        val day = today()
        var number = (listed().filter { it.day == day }.maxOfOrNull { it.number } ?: 0) + 1
        while (!File(place, "$day-$number.jsonl").createNewFile()) number += 1
        val before = target
        return Target(File(place, "$day-$number.jsonl"), day).also { target = it; if (before != null) pack(before.file) }
    }

    // ---- keeping the folder small

    private class Listed(val file: File, val day: LocalDate, val number: Int) { val id get() = file.name.removeSuffix(".gz") }

    /** The files of the journal, oldest first. */
    private fun listed(): List<Listed> = place.listFiles().orEmpty().mapNotNull { file ->
        val (day, number) = FILE.matchEntire(file.name)?.destructured ?: return@mapNotNull null
        try { Listed(file, LocalDate.parse(day), number.toInt()) } catch (_: Exception) { null }
    }.sortedWith(compareBy({ it.day }, { it.number }))

    private fun pack(file: File) {
        val packed = File(file.path + ".gz")
        val temporary = File(packed.path + ".tmp")
        try {
            GZIPOutputStream(FileOutputStream(temporary)).use { out -> file.inputStream().use { it.copyTo(out) } }
            if (temporary.renameTo(packed)) file.delete()
        } catch (_: IOException) {
        } finally {
            temporary.delete()
        }
    }

    private fun tidy() {
        val day = today()
        tidied = day
        place.listFiles().orEmpty().forEach { if (it.name.endsWith(".gz.tmp")) it.delete() }
        for (item in listed()) if (item.file.name.endsWith(".jsonl") && item.file != target?.file) pack(item.file)
        // A day in the future comes from a clock that was or is wrong. It would never grow old, so it is the first to go when
        // space is short, and only then: with the clock wrong now, it is in truth the newest.
        val (future, rest) = listed().filter { it.file != target?.file }.partition { it.day > day.plusDays(1) }
        val old = longPast(rest.associate { it.id to ChronoUnit.DAYS.between(it.day, day) - limits.days }, day)
        var total = (future + rest).sumOf { it.file.length() } + limits.fileBytes
        for (item in future + rest) if (total > limits.totalBytes || item.id in old) { total -= item.file.length(); item.file.delete() }
    }

    /**
     * Which of these may be deleted for their age. One look with a clock that is months ahead would find everything too old, so
     * a file goes only when it was found old, or nearly so, a week before as well (`fanotes/electron/audit/past.cjs`).
     */
    private fun longPast(daysOver: Map<String, Long>, day: LocalDate): Set<String> {
        val file = File(folder, "past.json")
        val before = try { (parseJson(file.readText()) as JsonValue.Obj).fields.mapValues { LocalDate.parse((it.value as JsonValue.Str).value) } } catch (_: Exception) { emptyMap() }
        val since = daysOver.filterValues { it > -7 }.mapValues { (id, _) -> before[id]?.takeIf { it <= day } ?: day }
        try { if (since.isEmpty()) file.delete() else if (since != before) replace(file, JsonValue.Obj().also { out -> since.forEach { (id, at) -> out.put(id, jsonString(at.toString())) } }.stringify()) } catch (_: IOException) { return emptySet() }
        return since.filter { (id, at) -> daysOver.getValue(id) > 0 && ChronoUnit.DAYS.between(at, day) >= 7 }.keys
    }

    // ---- for the owner and the audit access. All of these wait for the disk: never call them on the main thread.

    /** Runs [work] on the thread of the journal and waits for it. */
    fun <T> onOwnThread(work: () -> T): T = try { worker.submit(Callable(work)).get() } catch (error: java.util.concurrent.ExecutionException) { throw error.cause ?: error }

    /** Writes what waits. With a limit for the moment after which there may be none (a crash). */
    fun flush(waitMs: Long = 10_000) { try { worker.submit(Runnable { write() }).get(waitMs, TimeUnit.MILLISECONDS) } catch (_: Exception) { } }

    /** The owner's choice. No file: the default. A file that cannot be read may say "off", so it counts as that. */
    private fun readChoice(): Boolean = if (!choiceFile.exists()) JOURNAL_ON_BY_DEFAULT else try { (parseJson(choiceFile.readText()) as JsonValue.Obj).bool("on") == true } catch (_: Exception) { false }

    /** Off stops at once, even when the choice cannot be saved; the error then tells the caller so. What was written stays until [clear]. */
    fun setOn(value: Boolean) {
        val was = status().on
        if (!value) {
            if (was) { record(Level.INFO, "audit", "journal-off"); flush() }
            on = false
            synchronized(lock) { waiting.clear() }
        }
        onOwnThread { replace(choiceFile, jsonObject("on" to jsonBool(value)).stringify() + "\n") }
        if (!value) return
        on = true
        retryAt = Long.MIN_VALUE
        if (!was) record(Level.INFO, "audit", "journal-on")
    }

    /** Removes every line and the key. True when nothing is left. */
    fun clear(): Boolean {
        val gone = onOwnThread {
            synchronized(lock) { waiting.clear(); shares.clear() }
            target = null
            names = null
            place.deleteRecursively() and listOf(keyFile, File(keyFile.path + ".tmp"), File(folder, "past.json"), File(folder, "past.json.tmp")).map { it.delete() || !it.exists() }.all { it }
        }
        record(Level.INFO, "audit", "journal-cleared", details = mapOf("complete" to gone))
        return gone
    }

    fun status(): Status = onOwnThread {
        if (on == null) on = readChoice()
        val files = listed()
        Status(on == true, files.sumOf { it.file.length() }, files.size, files.firstOrNull()?.day?.toString(), failure)
    }

    /** The files of the journal, oldest first, for [AuditBundle]. Only on the thread of the journal, which cannot change them meanwhile. */
    internal fun files(): List<File> { write(); return listed().map { it.file } }

    companion object {
        /** The areas of the desktop: a tool that reads both knows them. */
        val AREAS = setOf("app", "window", "ipc", "vault", "save", "open", "sync", "conflict", "convert", "import", "history", "trash", "update", "share", "search", "recognise", "ai", "addon", "disk", "settings", "audit")
        private val EVENT = Regex("[a-z][a-z0-9-]{0,39}(?:\\.[a-z0-9-]{1,40})?")
        private val CODE = Regex("[A-Za-z0-9][A-Za-z0-9_.-]{0,39}")
        private val DETAIL = Regex("[a-zA-Z][a-zA-Z0-9]{0,31}")
        private val KEY = Regex("[0-9a-f]{64}")
        internal val FILE = Regex("(\\d{4}-\\d{2}-\\d{2})-(\\d{1,6})\\.jsonl(?:\\.gz)?")
        private fun hex(bytes: Int) = ByteArray(bytes).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }
}
