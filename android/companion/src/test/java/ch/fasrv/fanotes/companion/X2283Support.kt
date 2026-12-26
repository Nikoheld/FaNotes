package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.sync.SyncApi
import ch.fasrv.fanotes.sync.SyncEngine
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.FanoteWorkspace
import ch.fasrv.fanotes.vault.FanoteWorkspaceOptions
import ch.fasrv.fanotes.vault.NoteStore
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.robolectric.Shadows.shadowOf

/** Shared by the #2283 tests: the app as it runs, the desktop's engine against the real server code, made-up data. */
internal object X2283 {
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
            .also { it.isDaemon = true; it.name = "x2283-$name"; it.start() }
    }

    fun join(limit: Long, vararg works: Work) {
        val until = System.currentTimeMillis() + limit
        while (works.any { it.thread.isAlive }) {
            if (System.currentTimeMillis() > until) {
                val stuck = works.filter { it.thread.isAlive }
                val traces = Thread.getAllStackTraces().filterKeys { it.name.startsWith("x2283") || it.name.startsWith("fanotes") || it.name.startsWith("Default") }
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
        val root = Files.createTempDirectory("x2283-read").toFile()
        val work = Files.createTempDirectory("x2283-work").toFile()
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

    fun repository(): File = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
        .first { File(it, "fanotes/scripts/cross-client-sync-driver.mjs").isFile }

    class Driver(migration: Boolean) : AutoCloseable {
        private val process = ProcessBuilder("node", "scripts/cross-client-sync-driver.mjs")
            .directory(File(repository(), "fanotes"))
            .redirectError(ProcessBuilder.Redirect.INHERIT)
            .apply { if (migration) environment()["FANOTES_FANOTE_MIGRATION"] = "1" else environment().remove("FANOTES_FANOTE_MIGRATION") }
            .start()
        private val lines = LinkedBlockingQueue<String>()
        private var next = 1
        val origin: String

        init {
            Thread { process.inputStream.bufferedReader().forEachLine { lines.put(it) } }.apply { isDaemon = true }.start()
            origin = answer { it.optBoolean("ready") }.getString("origin")
        }

        private fun answer(wanted: (JSONObject) -> Boolean): JSONObject {
            while (true) {
                val line = lines.poll(120, TimeUnit.SECONDS) ?: error("the desktop driver did not answer")
                val parsed = runCatching { JSONObject(line) }.getOrNull() ?: continue
                if (wanted(parsed)) return parsed
            }
        }

        @Synchronized
        fun call(op: String, vararg args: Pair<String, Any?>): JSONObject {
            val id = next++
            val request = JSONObject().put("id", id).put("op", op)
            for ((key, value) in args) request.put(key, value)
            process.outputStream.write((request.toString() + "\n").toByteArray())
            process.outputStream.flush()
            val answer = answer { it.optInt("id", -1) == id && it.has("ok") }
            check(answer.getBoolean("ok")) { "desktop $op failed: ${answer.optString("error")}" }
            return answer.optJSONObject("result") ?: JSONObject()
        }

        fun bytes(device: String, path: String): ByteArray = Base64.getDecoder().decode(call("read", "device" to device, "path" to path).getString("base64"))

        fun write(device: String, path: String, bytes: ByteArray) {
            call("write", "device" to device, "path" to path, "base64" to Base64.getEncoder().encodeToString(bytes))
        }

        fun files(device: String): Map<String, ByteArray> {
            val listed = call("list", "device" to device).getJSONArray("files")
            return (0 until listed.length()).map { listed.optJSONObject(it)?.optString("path") ?: listed.getString(it) }
                .associateWith { bytes(device, it) }
        }

        override fun close() {
            runCatching { call("exit") }
            if (!process.waitFor(20, TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }

    /** The app's client refuses http; the local test server speaks only that. */
    fun redirect(engine: SyncEngine, origin: String) {
        val api = SyncEngine::class.java.getDeclaredField("api").apply { isAccessible = true }.get(engine)
        SyncApi::class.java.getDeclaredField("origin").apply { isAccessible = true }.set(api, origin)
        SyncApi::class.java.getDeclaredField("transport").apply { isAccessible = true }
            .set(api, ch.fasrv.fanotes.sync.OkHttpSyncTransport(okhttp3.OkHttpClient(), { mapOf("Accept-Language" to "de-CH") }))
    }

    /** The app's host, unchanged but for the sign-in: Robolectric has no AndroidKeyStore to seal it with. */
    fun attach(graph: CompanionGraph) {
        val real = graph.host()
        graph.engine.attach(object : ch.fasrv.fanotes.sync.SyncHost by real {
            @Volatile private var kept: String? = null
            override suspend fun readSecrets(): String? = kept
            override suspend fun writeSecrets(json: String?) { kept = json }
        })
    }
}
