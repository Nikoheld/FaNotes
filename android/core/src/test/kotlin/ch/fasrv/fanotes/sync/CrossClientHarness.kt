package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.vault.DirectoryVault
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * The desktop side of the cross-client sync tests: `fanotes/scripts/cross-client-sync-driver.mjs` runs the real
 * sync server and the real desktop engine (Electron host on temp vaults) and takes one JSON command per line.
 * Null when the repository's desktop dependencies are not installed (see [CrossClientSyncTest]).
 */
class DesktopDriver private constructor(private val process: Process, val origin: String, private val lines: LinkedBlockingQueue<String>) : AutoCloseable {
    private val writer = OutputStreamWriter(process.outputStream, StandardCharsets.UTF_8)
    private var nextId = 1

    fun call(op: String, vararg args: Pair<String, Any?>): JsonValue.Obj {
        val id = nextId++
        val request = JsonValue.Obj()
        request.put("id", jsonNumber(id.toDouble()))
        request.put("op", jsonString(op))
        for ((key, value) in args) {
            request.put(
                key,
                when (value) {
                    null -> JsonValue.Null
                    is String -> jsonString(value)
                    is Boolean -> jsonBool(value)
                    is Number -> jsonNumber(value.toDouble())
                    is List<*> -> JsonValue.Arr(value.map { jsonString(it.toString()) }.toMutableList())
                    else -> error("unsupported argument $key")
                },
            )
        }
        synchronized(writer) {
            writer.write(request.stringify())
            writer.write("\n")
            writer.flush()
        }
        while (true) {
            val line = lines.poll(180, TimeUnit.SECONDS) ?: error("The desktop driver did not answer $op within 180 s.")
            val parsed = runCatching { parseJson(line) as? JsonValue.Obj }.getOrNull() ?: continue
            // The server's request log shares stdout; only answers carry an id and ok.
            if (parsed.double("id")?.toInt() != id || parsed["ok"] == null) continue
            if (parsed.bool("ok") != true) throw AssertionError("desktop $op failed: ${parsed.string("error")}")
            return parsed.obj("result") ?: JsonValue.Obj()
        }
    }

    override fun close() {
        runCatching { call("exit") }
        runCatching { writer.close() }
        if (!process.waitFor(20, TimeUnit.SECONDS)) process.destroyForcibly()
    }

    companion object {
        /** The repository root (holds fanotes/ and fanotes-site/), found from the Gradle working directory. */
        fun repositoryRoot(): File? {
            // A checkout of another branch's desktop side (its driver and server), to run this side against it.
            System.getenv("FANOTES_CROSS_SYNC_ROOT")?.takeIf { it.isNotBlank() }?.let { return File(it).absoluteFile }
            var directory: File? = File(System.getProperty("user.dir")).absoluteFile
            while (directory != null) {
                if (File(directory, "fanotes/scripts/cross-client-sync-driver.mjs").isFile && File(directory, "fanotes-site/sync-api.mjs").isFile) return directory
                directory = directory.parentFile
            }
            return null
        }

        /** Why the driver cannot run here, or null when it can. */
        fun unavailableReason(): String? {
            val root = repositoryRoot() ?: return "repository root with fanotes/ not found"
            if (!File(root, "fanotes/node_modules/vite/package.json").isFile) return "fanotes/node_modules is not installed (npm ci in fanotes/)"
            val node = runCatching { ProcessBuilder("node", "--version").redirectErrorStream(true).start().let { it.waitFor(20, TimeUnit.SECONDS); it.exitValue() } }.getOrNull()
            if (node != 0) return "node is not on PATH"
            return null
        }

        fun start(): DesktopDriver {
            val root = repositoryRoot() ?: error("repository root not found")
            val builder = ProcessBuilder("node", "scripts/cross-client-sync-driver.mjs")
                .directory(File(root, "fanotes"))
                .redirectError(ProcessBuilder.Redirect.INHERIT)
            // The server switch for `.fanote` conversions (FANOTE-SERVER-API.md 3): a test converts its account the way
            // a device does (claim, progress, done). Without a claim nothing changes for the other tests.
            builder.environment()["FANOTES_FANOTE_MIGRATION"] = "1"
            val process = builder.start()
            val lines = LinkedBlockingQueue<String>()
            Thread({
                BufferedReader(InputStreamReader(process.inputStream, StandardCharsets.UTF_8)).use { reader ->
                    while (true) lines.put(reader.readLine() ?: break)
                }
            }, "desktop-driver-out").apply { isDaemon = true }.start()
            while (true) {
                val line = lines.poll(180, TimeUnit.SECONDS) ?: run {
                    process.destroyForcibly()
                    error("The desktop driver did not start within 180 s.")
                }
                val parsed = runCatching { parseJson(line) as? JsonValue.Obj }.getOrNull() ?: continue
                if (parsed.bool("ready") == true) return DesktopDriver(process, parsed.string("origin")!!, lines)
            }
        }
    }
}

/** A desktop device of the driver, named [name]. */
class Desktop(private val driver: DesktopDriver, val name: String, platform: String = "linux", mergeBases: Boolean = false) {
    init {
        driver.call("device", "name" to name, "platform" to platform, "mergeBases" to mergeBases)
    }

    fun createAccount(username: String, password: String) = driver.call("createAccount", "device" to name, "username" to username, "password" to password)
    fun register(email: String, password: String) = driver.call("register", "device" to name, "email" to email, "password" to password)
    fun login(who: String, password: String) = driver.call("login", "device" to name, "who" to who, "password" to password)
    fun logout() = driver.call("logout", "device" to name)
    fun setVaultSync(enabled: Boolean) = driver.call("setVaultSync", "device" to name, "enabled" to enabled)

    /** The desktop's `.fanote` setting (driver op of the desktop `.fanote` sync PR); false when the driver lacks it. */
    fun setFanote(enabled: Boolean): Boolean = runCatching { driver.call("setFanote", "device" to name, "enabled" to enabled) }.isSuccess

    /** The desktop saves a markdown `.fanote` with its own core library. */
    fun fanote(path: String, markdown: String, title: String) = driver.call("fanote", "device" to name, "path" to path, "markdown" to markdown, "title" to title)

    /** What the desktop reads from a `.fanote`: kind, title, contentHash, entries, previewStale, markdown, syncKind. */
    fun fanoteInfo(path: String) = driver.call("fanoteInfo", "device" to name, "path" to path)
    fun state() = driver.call("state", "device" to name)

    /** One cycle; fails the test unless it ends idle. */
    fun sync(): JsonValue.Obj {
        val state = driver.call("sync", "device" to name)
        if (state.string("status") != "idle") throw AssertionError("desktop $name sync ended ${state.string("status")}: ${state.string("error")}\n${log(state)}")
        return state
    }

    fun put(path: String, bytes: ByteArray, mtimeMs: Long? = null) {
        driver.call("write", "device" to name, "path" to path, "base64" to Base64.getEncoder().encodeToString(bytes), "mtimeMs" to mtimeMs)
    }

    fun put(path: String, text: String) = put(path, text.toByteArray(StandardCharsets.UTF_8))
    fun bytes(path: String): ByteArray? = driver.call("read", "device" to name, "path" to path).string("base64")?.let { Base64.getDecoder().decode(it) }
    fun text(path: String): String? = bytes(path)?.toString(StandardCharsets.UTF_8)
    fun files(): List<String> = driver.call("list", "device" to name).array("files")!!.items.map { (it as JsonValue.Str).value }
    fun folders(): List<String> = driver.call("folders", "device" to name).array("folders")!!.items.map { (it as JsonValue.Str).value }
    fun remove(path: String) = driver.call("remove", "device" to name, "path" to path)
    /** The desktop's homework view deletes task [id] (with its tombstone). */
    fun deleteHomework(id: String) = driver.call("homeworkDelete", "device" to name, "taskId" to id)
    /** Task ids the desktop's homework view shows, and the ids of its tombstones. */
    fun homework(): Pair<List<String>, List<String>> = driver.call("homeworkIds", "device" to name).let { result ->
        result.array("ids")!!.items.map { (it as JsonValue.Str).value } to result.array("deleted")!!.items.map { (it as JsonValue.Str).value }
    }
    fun rename(from: String, to: String) = driver.call("rename", "device" to name, "from" to from, "to" to to)

    companion object {
        fun log(state: JsonValue.Obj) = state.array("log")?.items.orEmpty().joinToString("\n") { (it as? JsonValue.Str)?.value.orEmpty() }
    }
}

/**
 * An Android client exactly as the apps build it: the shared [SyncEngine] over OkHttp, a [DirectoryVault] (Kanti+'s
 * vault; the tablet's app-private vault is the same class) and the host the apps pass (CompanionGraph.host()).
 * [platform] is `android` for the tablet app and `android-phone` for Kanti+.
 */
class AndroidDevice(origin: String, val name: String, platform: String, root: Path, history: Boolean = false, mergeBases: Boolean = false) : AutoCloseable {
    val vaultDir: Path = Files.createDirectories(root.resolve("vault"))
    private val stateDir: Path = Files.createDirectories(root.resolve("sync-state"))
    val vault = DirectoryVault(vaultDir)
    @Volatile private var secrets: String? = null
    /** How often a file's content was fetched from the server. */
    val downloads = java.util.concurrent.atomic.AtomicInteger()
    /** How often a file's content was sent to the server. */
    val uploads = java.util.concurrent.atomic.AtomicInteger()
    /** Every file the sync read whole, in order. */
    val reads = java.util.concurrent.ConcurrentLinkedQueue<String>()
    /** Runs once, while the next file is being fetched. */
    @Volatile var duringDownload: (() -> Unit)? = null
    private val http = OkHttpSyncTransport(plainHttpTestClient(), defaultHeaders = { mapOf("Accept-Language" to "de-CH") })
    /** Whatever this device sends of its files does not arrive. */
    @Volatile var onlyReads = false
    /** Files that are fetched arrive damaged. */
    @Volatile var damaged = false
    private val counting = object : SyncTransport {
        private fun count(request: SyncHttpRequest) { if (onlyReads && request.method != "GET" && "/files" in request.url) throw java.io.IOException("only reading"); if (request.method == "PUT" && "/files/" in request.url) uploads.incrementAndGet(); if (request.method == "GET" && "/files/" in request.url) { downloads.incrementAndGet(); duringDownload?.let { duringDownload = null; it() } } }
        override suspend fun execute(request: SyncHttpRequest): SyncHttpResponse { alive(); count(request); return http.execute(request).let { if (damaged && request.method == "GET" && "/files/" in request.url) it.copy(body = it.body.reversedArray()) else it } }
        override suspend fun executeTo(request: SyncHttpRequest, open: (status: Int, headers: Map<String, String>) -> java.io.OutputStream?): SyncHttpResponse { alive(); count(request); return http.executeTo(request, open) }
    }
    val api = SyncApi(
        counting,
        origin,
        clientHeader = { syncClientHeader(if (platform == "android-phone") "kantiplus" else "tablet", "2026.12.3", "android", listOf(FANOTE_CAPABILITY)) },
    )
    /** The changes the sync made to this disk: a file written or taken away, its own state saved. */
    @Volatile var changes = 0
        private set
    /** The app ends right after so many more [changes]; nothing reaches the disk or the server until [restart]. */
    @Volatile var endAfter = Int.MAX_VALUE
    private fun alive() { if (endAfter <= 0) throw java.io.IOException("the app has ended") }
    private inline fun <T> change(block: () -> T): T { alive(); return block().also { changes += 1; endAfter -= 1 } }
    /** Files that cannot be taken away now. */
    @Volatile var stuck: Set<String> = emptySet()
    /** Files there is no room for now. */
    @Volatile var full: (String) -> Boolean = { false }
    /** How long a delete of a PDF's handwriting waits; null: as in the apps. */
    var inkWaitMs: Long? = null
        set(value) { field = value; value?.let { engine.inkDeleteWaitMs = it } }
    /** Notes "open in an editor": the sync leaves them alone. */
    @Volatile var busy: Set<String> = emptySet()
    /** Runs after each look of the sync at the whole folder, before the sync goes on with what it saw. */
    @Volatile var afterScan: (() -> Unit)? = null
    /** The version history has no room: a merge may not write over this device's version. */
    @Volatile var refuseHistory = false
    /** Runs when a version is in the history and the file is not replaced yet, under the lock of the name. */
    @Volatile var whileKept: (() -> Unit)? = null
    /** The app storage takes no small record any more: it is full or read-only. */
    @Volatile var recordsFail: java.io.IOException? = null
    /** The small records are there but cannot be read now. */
    @Volatile var recordsUnreadable = false
    /** Bytes written into the small records so far. */
    val recordBytes = java.util.concurrent.atomic.AtomicLong()
    /** The apps' pause between two rounds of the conversion, without the waiting. */
    private val lists = ListsBesideArchives(quietMs = 0) { vault }
    private val newEngine = { SyncEngine(api, SyncEngineOptions(platform = platform, deviceName = { name }, automatic = { false }, includeHistory = { history }, isPathBusy = { it in busy }, onApplied = { written, _ -> lists.applied(written) })) }
    @Volatile var engine = newEngine()
        private set
    private val recordDir: java.io.File = Files.createDirectories(root.resolve("records")).toFile()
    private fun record(slot: String) = java.io.File(recordDir, sha256Hex(slot.toByteArray()) + ".json")
    private val host = object : SyncHost {
        override suspend fun vaultId(): String = "vault-$name"
        override suspend fun scan(): List<SyncScanEntry> = alive().let { vault }.walkFiles().map { SyncScanEntry(it.path, it.size, it.mtimeMs) }.also { afterScan?.invoke() }
        override suspend fun read(path: String): ByteArray { alive(); reads += path; return vault.read(path) ?: throw NoSuchElementException(path) }
        override suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry {
            if (full(path)) throw java.io.IOException("No space left on device")
            change { vault.write(path, bytes) }
            return SyncScanEntry(path, bytes.size.toLong(), vault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
        }
        /** As the apps do it: the look, the version and the write under one lock. */
        override suspend fun writeKeeping(path: String, bytes: ByteArray, mtimeMs: Long, here: ByteArray): SyncScanEntry? = ch.fasrv.fanotes.vault.ifFileUnchanged(vault, null, path, sha256Hex(here)) {
            if (refuseHistory) throw ch.fasrv.fanotes.vault.VersionNotKeptException(path)
            change { ch.fasrv.fanotes.vault.keepVersionOrRefuse(vault, path, here, bytes) }
            whileKept?.invoke()
            if (full(path)) throw java.io.IOException("No space left on device")
            change { vault.write(path, bytes) }
            SyncScanEntry(path, bytes.size.toLong(), vault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
        }
        override suspend fun remove(path: String) { if (path in stuck) throw java.io.IOException("in use"); change { vault.delete(path) } }
        override suspend fun trash(path: String) {
            if (path in stuck) throw java.io.IOException("in use")
            change { ch.fasrv.fanotes.vault.trashVaultFile(vault, path, "sync-${java.util.UUID.randomUUID()}", ch.fasrv.fanotes.famd.isoNow()) }
        }
        override suspend fun readMergeBase(slot: String): String? {
            if (recordsUnreadable) throw java.io.IOException("Input/output error")
            return record(slot).takeIf { it.isFile }?.readText()
        }
        override suspend fun writeMergeBase(slot: String, json: String?) { recordsFail?.let { throw it }; if (json == null || !mergeBases) record(slot).delete() else json.toByteArray().let { recordBytes.addAndGet(it.size.toLong()); ch.fasrv.fanotes.vault.writeFileAtomically(record(slot), it) } }
        override suspend fun keepBeforeMerge(path: String, bytes: ByteArray, merged: ByteArray, lasting: Boolean): Boolean = !refuseHistory && ch.fasrv.fanotes.vault.keepVersionBeforeMerge(vault, path, bytes, merged, lasting)
        override suspend fun readState(vaultId: String): String? = stateDir.resolve("state.json").toFile().takeIf { it.isFile }?.readText()
        override suspend fun writeState(vaultId: String, json: String?) {
            val file = stateDir.resolve("state.json").toFile()
            change { if (json == null) file.delete() else ch.fasrv.fanotes.vault.writeFileAtomically(file, json.toByteArray()) }
        }
        override suspend fun readSecrets(): String? = secrets
        override suspend fun writeSecrets(json: String?) { secrets = json }
    }

    init {
        engine.attach(host)
        runBlocking { engine.start() }
    }

    /** The small records beside the state are gone, or [json] stands in each of them (an older build, a damaged file). */
    fun replaceRecords(json: String? = null) = recordDir.listFiles()!!.forEach { if (json == null) it.delete() else it.writeText(json) }

    /** What the app has written down at this moment, for [restart]. A record goes only after the state that settles it: records first. */
    fun written(): Written = Written(recordDir.listFiles()!!.filter { it.extension == "json" }.associate { it.name to it.readBytes() }, stateDir.resolve("state.json").toFile().readText())
    class Written(val records: Map<String, ByteArray>, val state: String)

    /** The app is killed and starts again: only what it wrote down is left ([state] and [records] may change that). No sync yet. */
    fun restart(records: Map<String, ByteArray>? = null, state: (String) -> String = { it }) {
        engine.close()
        records?.let { kept ->
            recordDir.listFiles()!!.forEach { it.delete() }
            kept.forEach { (name, bytes) -> java.io.File(recordDir, name).writeBytes(bytes) }
        }
        stateDir.resolve("state.json").toFile().let { file -> if (file.isFile) file.writeText(state(file.readText())) }
        endAfter = Int.MAX_VALUE
        engine = newEngine()
        inkWaitMs?.let { engine.inkDeleteWaitMs = it }
        engine.attach(host)
        runBlocking { engine.start(syncNow = false) }
    }

    /**
     * The apps' loop in short: a round of the conversion ([FanoteRollout], a converted account) when the pause ends early
     * because the sync brought a list that now lies beside its archive. False: the next round is the hourly one.
     */
    fun convertsSoon(work: java.io.File): Boolean = runBlocking {
        kotlinx.coroutines.withTimeoutOrNull(1_000) { lists.pause(soon = false) } ?: return@runBlocking false
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            ch.fasrv.fanotes.vault.FanoteMigration(vault, work.apply { mkdirs() }, ch.fasrv.fanotes.fanote.FanoteGenerator("Kanti+", "2026.12.3", "android"), hooks = syncHooksFor(engine)).run()
        }
        true
    }

    fun login(who: String, password: String) = runBlocking { engine.login(who, password); settle() }
    fun register(email: String, password: String) = runBlocking { engine.register(email, password); settle() }
    fun logout() = runBlocking { engine.logout() }

    /**
     * This device converts the account to `.fanote` as its leader would (FanoteRollout): claim, progress, done. The
     * vault itself is left alone; the test only needs the account `converted`, so every client sends archives.
     */
    fun convertAccount(): FanoteFormatState = runBlocking {
        val session = engine.currentSession() ?: error("android $name is not signed in")
        val claimed = api.fanoteStep(session, "claim")
        check(claimed is FanoteStepResult.Ok && claimed.state.youAreLeader) { "claim refused: $claimed" }
        check(api.fanoteProgress(session, 0, 1) is FanoteStepResult.Ok) { "progress refused" }
        check(api.fanoteProgress(session, 1, 1) is FanoteStepResult.Ok) { "progress refused" }
        val done = api.fanoteStep(session, "done")
        check(done is FanoteStepResult.Ok) { "done refused: $done" }
        engine.recheckFanoteState()
        done.state
    }

    /** Lets the cycle a sign-in schedules on its own finish, so it never interleaves with the test's next step. */
    private suspend fun settle() {
        withTimeout(120_000) { while (engine.state.value.status == SyncStatus.SYNCING || (engine.state.value.lastSyncAt == null && engine.state.value.error == null && engine.state.value.status != SyncStatus.IDLE)) delay(10) }
        delay(50)
        withTimeout(120_000) { while (engine.state.value.status == SyncStatus.SYNCING) delay(10) }
    }

    /** One cycle; fails the test unless it ends idle. */
    fun sync(): SyncPublicState = runBlocking {
        withTimeout(180_000) { engine.syncNow("manual") }
        val state = engine.state.value
        if (state.status != SyncStatus.IDLE) throw AssertionError("android $name sync ended ${state.status}: ${state.error}\n${log()}")
        state
    }

    /** A cycle that may fail: the app ends in it ([endAfter]). */
    fun trySync() = runBlocking { runCatching { withTimeout(180_000) { engine.syncNow("manual") } }; Unit }

    fun log() = engine.state.value.log.joinToString("\n") { "${it.level}: ${it.text}" }

    /** The app saves a note (NoteStore / the editors write through the vault, then tell the engine). */
    fun put(path: String, bytes: ByteArray) {
        vault.write(path, bytes)
        engine.notifyLocalChange()
    }

    fun put(path: String, text: String) = put(path, text.toByteArray(StandardCharsets.UTF_8))
    fun bytes(path: String): ByteArray? = vault.read(path)
    fun text(path: String): String? = bytes(path)?.toString(StandardCharsets.UTF_8)
    fun files(): List<String> = vault.walkFiles().map { it.path }.sorted()
    fun folders(): List<String> = Files.walk(vaultDir).use { stream ->
        stream.filter { Files.isDirectory(it) && it != vaultDir }.map { vaultDir.relativize(it).toString().replace('\\', '/') }.sorted().toList()
    }

    /** The app deletes a note or folder and tells the engine (FaNotesViewModel / Kanti+ file screen). */
    fun remove(path: String) = runBlocking {
        vault.delete(path)
        engine.markDeleted(path)
    }

    /** The app renames or moves a note or folder. */
    fun rename(from: String, to: String) = runBlocking {
        vault.move(from, to)
        engine.markDeleted(from)
    }

    override fun close() = engine.close()
}
