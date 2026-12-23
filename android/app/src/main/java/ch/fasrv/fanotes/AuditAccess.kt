package ch.fasrv.fanotes

import android.os.SystemClock
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.getAndUpdate

/**
 * Whether a program on a connected computer may read the report of this tablet ([AuditProvider]). Off until the owner
 * switches it on in Settings, for a time the owner picks.
 *
 * It lives in memory only, so nothing can bring it back or forge it: no file, setting, sync, backup or command holds it, and it
 * is off after an update, a restart, a crash and whenever Android ended the app. It answers only while FaNotes is on the screen,
 * where [AuditBar] shows it. Every reading is written down before its answer goes out; if it cannot be, there is no answer.
 */
class AuditAccess(
    logFile: File,
    private val vault: () -> String,
    private val visible: () -> Boolean,
    private val clock: () -> Long = System::currentTimeMillis,
    private val running: () -> Long = SystemClock::elapsedRealtime,
    private val later: (Runnable) -> Unit = { it.run() },
) {
    /** [until]: for the owner to read. [endsAt]: what counts, on the clock nobody can change. */
    class Session internal constructor(val from: Long, val until: Long, internal val endsAt: Long, internal val vault: String) { @Volatile internal var readings = 0 }

    enum class State { OFF, HIDDEN, ON }

    val log = AuditAccessLog(logFile)
    private val current = MutableStateFlow<Session?>(null)
    val session: StateFlow<Session?> = current

    /**
     * Called by the settings card after the owner said yes, and by nothing else (AuditAccessTest holds that). Throws when the log
     * cannot be written: an access nobody could look up afterwards does not begin. Not on the main thread.
     */
    @Synchronized
    fun begin(minutes: Int) {
        require(minutes in CHOICES) { "Not one of the choices." }
        current.getAndUpdate { null }?.let { runCatching { log.ended(clock(), "again") } }
        val from = clock()
        log.began(from, minutes)
        current.value = Session(from, from + minutes * 60_000L, running() + minutes * 60_000L, vault())
    }

    /** Off in this moment, from any thread and without waiting; the line for the log follows on [later]. */
    fun end(reason: String) { current.value?.let { end(it, reason) } }

    private fun end(which: Session, reason: String) {
        if (!current.compareAndSet(which, null)) return
        val at = clock()
        later { try { log.ended(at, reason) } catch (_: IOException) { /* it is off all the same */ } }
    }

    /** Looked at again each time: the time, the vault and the screen can have changed. Never waits. */
    fun state(): State {
        val now = current.value ?: return State.OFF
        if (running() >= now.endsAt) end(now, "expired") else if (vault() != now.vault) end(now, "other-vault") else return if (visible()) State.ON else State.HIDDEN
        return State.OFF
    }

    /**
     * Makes the report and says whether it may be handed on. Not when the access is off, another report is being made, there were
     * too many, or its line cannot be written. [make] gives the size. The access is looked at before it, after it and once more
     * after the line: what the owner stops meanwhile is not handed on.
     */
    fun reading(make: () -> Long): Boolean {
        val began = current.value ?: return false
        if (state() != State.ON || !making.compareAndSet(false, true)) return false
        try {
            if (began.readings >= MAX_READINGS) return false
            val bytes = make()
            if (state() != State.ON || current.value !== began) return false
            try { log.read(clock(), bytes) } catch (_: IOException) { return false }
            began.readings += 1
            return state() == State.ON && current.value === began
        } finally { making.set(false) }
    }

    private val making = java.util.concurrent.atomic.AtomicBoolean()

    companion object {
        val CHOICES = listOf(15, 60, 240, 480)
        const val MAX_READINGS = 300
        internal fun number(value: Long) = jsonNumber(value.toDouble())
    }
}

/** When the access began and ended and every reading, for the owner. The newest [MAX] lines; no clock decides what goes. */
class AuditAccessLog(private val file: File) {
    /** [kind]: start, end or read. [count]: readings that follow each other are one line. */
    class Entry(val at: Long, val kind: String, val reason: String?, val bytes: Long, var count: Int = 1)

    private fun lines(): List<String> = try { file.readLines().filter { it.isNotBlank() } } catch (_: java.io.FileNotFoundException) { emptyList() }

    @Synchronized
    fun began(at: Long, minutes: Int) {
        val line = jsonObject("t" to AuditAccess.number(at), "k" to jsonString("start"), "minutes" to AuditAccess.number(minutes.toLong()))
        val kept = lines()
        // Room for a whole access, so that no line has to go while one runs.
        if (kept.size > MAX - AuditAccess.MAX_READINGS - 2) {
            val temporary = File(file.path + ".tmp")
            file.parentFile?.mkdirs()
            FileOutputStream(temporary).use { out -> out.write(kept.takeLast(MAX / 2).joinToString("") { "$it\n" }.toByteArray()); out.fd.sync() }
            if (!temporary.renameTo(file)) { temporary.delete(); throw IOException("rename") }
        }
        add(line)
    }

    fun ended(at: Long, reason: String) = add(jsonObject("t" to AuditAccess.number(at), "k" to jsonString("end"), "reason" to jsonString(reason)))

    fun read(at: Long, bytes: Long) = add(jsonObject("t" to AuditAccess.number(at), "k" to jsonString("read"), "b" to AuditAccess.number(bytes)))

    @Synchronized
    private fun add(line: JsonValue.Obj) {
        file.parentFile?.mkdirs()
        // On its own line, also after one that was cut off.
        FileOutputStream(file, true).use { out -> out.write("\n${line.stringify()}\n".toByteArray()); out.fd.sync() }
    }

    /** Newest first. An access without its end ended with the app. Not on the main thread. */
    @Synchronized
    fun entries(running: Boolean): List<Entry> {
        val out = mutableListOf<Entry>()
        for (line in try { lines() } catch (_: IOException) { emptyList() }) {
            val item = try { parseJson(line) as? JsonValue.Obj } catch (_: IllegalArgumentException) { null } ?: continue
            val entry = Entry(item.double("t")?.toLong() ?: continue, item.string("k") ?: continue, item.string("reason"), item.double("b")?.toLong() ?: 0L)
            val last = out.lastOrNull()
            if (entry.kind == "start" && last != null && last.kind != "end") out += Entry(last.at, "end", "closed", 0L)
            if (entry.kind == "read" && last?.kind == "read") { last.count += 1; continue }
            out += entry
        }
        val last = out.lastOrNull()
        if (!running && last != null && last.kind != "end") out += Entry(last.at, "end", "closed", 0L)
        return out.asReversed()
    }

    companion object { const val MAX = 1000 }
}
