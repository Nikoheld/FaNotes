package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.FanoteWorkspace
import ch.fasrv.fanotes.vault.FanoteWorkspaceOptions
import ch.fasrv.fanotes.vault.NoteStore
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import org.robolectric.Shadows.shadowOf

/** For [LeftoverWorkingCopyTest]: the app as it runs, made-up data. */
internal object LeftoverSupport {
    val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("Kanti+", "2026.12.3", "android")
    val app: Application get() = ApplicationProvider.getApplicationContext()

    fun idle() = shadowOf(Looper.getMainLooper()).idle()

    fun setUp() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    /** A worker thread while the main looper keeps running; [limit] is the hard time limit (a deadlock fails here). */
    class Work(val name: String, work: suspend () -> Unit) {
        @Volatile var failure: Throwable? = null
        val thread = Thread { try { kotlinx.coroutines.runBlocking { work() } } catch (error: Throwable) { failure = error } }
            .also { it.isDaemon = true; it.name = "leftover-$name"; it.start() }
    }

    fun join(limit: Long, vararg works: Work) {
        val until = System.currentTimeMillis() + limit
        while (works.any { it.thread.isAlive }) {
            if (System.currentTimeMillis() > until) {
                val stuck = works.filter { it.thread.isAlive }
                val traces = Thread.getAllStackTraces().filterKeys { it.name.startsWith("leftover") || it.name.startsWith("fanotes") || it.name.startsWith("Default") }
                    .entries.joinToString("\n") { (thread, stack) -> "${thread.name} ${thread.state} ${stack.take(8).joinToString(" < ")}" }
                error("DEADLOCK or too slow: ${stuck.map { it.name }} after $limit ms\n$traces")
            }
            idle(); Thread.sleep(1)
        }
        idle()
    }

    fun <T> await(what: String, limit: Long = 60_000, work: suspend () -> T): T {
        var value: Result<T>? = null
        val running = Work(what) { value = runCatching { work() } }
        join(limit, running)
        running.failure?.let { throw it }
        return value!!.getOrThrow()
    }

    fun until(what: String, limit: Long = 30_000, condition: () -> Boolean) {
        val end = System.currentTimeMillis() + limit
        while (!condition()) {
            check(System.currentTimeMillis() < end) { "did not happen: $what" }
            idle(); Thread.sleep(2)
        }
        idle()
    }

    fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    /** One archive: every entry read (the reader checks each CRC), its text, strokes and boxes. */
    class Held(val created: String, val markdown: String, val strokes: List<String>, val boxes: List<String>, val preview: Boolean)

    fun read(bytes: ByteArray): Held {
        openFanote(bytes).use { archive -> for (name in archive.names) archive.read(name) }
        val root = Files.createTempDirectory("leftover-read").toFile()
        val work = Files.createTempDirectory("leftover-work").toFile()
        try {
            File(root, "x.fanote").writeBytes(bytes)
            val io = DirectoryVault(root.toPath())
            val workspace = FanoteWorkspace(io, work, FanoteWorkspaceOptions(generator = generator))
            val note = NoteStore(io, fanote = workspace).readNote("x.fanote")
            val boxes = (note.payload["textFields"] as? JsonValue.Arr)?.items?.mapNotNull { (it as? JsonValue.Obj)?.string("text") }.orEmpty()
            return openFanote(bytes).use { Held(it.manifest.created, note.markdown, note.document.strokes.map { s -> s.color.lowercase() }, boxes, "preview.pdf" in it.names) }
        } finally {
            root.deleteRecursively(); work.deleteRecursively()
        }
    }
}
