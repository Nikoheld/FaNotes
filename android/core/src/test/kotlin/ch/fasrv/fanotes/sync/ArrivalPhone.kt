package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.DirectoryVault
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption

/**
 * A phone as its own process, for `fanotes/scripts/check-sync-arrival-desktop.mjs`: the Kotlin sync engine with automatic
 * sync on, over a folder. One JSON command per line on stdin, one JSON answer per line on stdout.
 * `ArrivalPhone <server origin> <folder>`
 */
object ArrivalPhone {
    @JvmStatic
    fun main(args: Array<String>) = runBlocking {
        val root = Path.of(args[1])
        val vaultDir = Files.createDirectories(root.resolve("vault"))
        val vault = DirectoryVault(vaultDir)
        var secrets: String? = null
        val stateFile = root.resolve("state.json").toFile()
        val api = SyncApi(OkHttpSyncTransport(OkHttpClient(), defaultHeaders = { emptyMap() }), args[0], clientHeader = { syncClientHeader("kantiplus", "2026.12.3", "android", listOf(FANOTE_CAPABILITY)) })
        val engine = SyncEngine(api, SyncEngineOptions(platform = "android-phone", deviceName = { "Phone" }, automatic = { true }))
        engine.attach(object : SyncHost {
            override suspend fun vaultId() = "vault-arrival"
            override suspend fun scan() = vault.walkFiles().map { SyncScanEntry(it.path, it.size, it.mtimeMs) }
            override suspend fun read(path: String) = vault.read(path) ?: throw NoSuchElementException(path)
            override suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry { vault.write(path, bytes); return SyncScanEntry(path, bytes.size.toLong(), vault.mtime(path)) }
            override suspend fun remove(path: String) { vault.delete(path) }
            override suspend fun readState(vaultId: String) = stateFile.takeIf { it.isFile }?.readText()
            override suspend fun writeState(vaultId: String, json: String?) { if (json == null) stateFile.delete() else stateFile.writeText(json) }
            override suspend fun readSecrets() = secrets
            override suspend fun writeSecrets(json: String?) { secrets = json }
        })
        engine.start()
        while (true) {
            val command = parseJson(readlnOrNull() ?: break) as JsonValue.Obj
            fun text(key: String) = (command[key] as? JsonValue.Str)?.value ?: ""
            val answer = runCatching {
                when (text("op")) {
                    "login" -> engine.login(text("user"), text("password"))
                    "sync" -> engine.syncNow("manual")
                    // The app copied picked files into the vault (uploadFiles) and tells the engine once at the end.
                    "add" -> {
                        (command["files"] as JsonValue.Arr).items.forEach { item ->
                            val file = item as JsonValue.Obj
                            val target = vaultDir.resolve((file["path"] as JsonValue.Str).value)
                            Files.createDirectories(target.parent)
                            Files.copy(Path.of((file["from"] as JsonValue.Str).value), target, StandardCopyOption.REPLACE_EXISTING)
                        }
                        announce(engine, (command["files"] as JsonValue.Arr).items.map { ((it as JsonValue.Obj)["path"] as JsonValue.Str).value })
                    }
                    else -> Unit
                }
                engine.state.value.let { "{\"ok\":true,\"status\":\"${it.status}\",\"error\":${it.error?.let { e -> "\"" + e.replace("\"", "'") + "\"" } ?: "null"}}" }
            }.getOrElse { "{\"ok\":false,\"error\":\"${it.toString().replace("\"", "'")}\"}" }
            println(answer)
            System.out.flush()
        }
        engine.close()
    }

    private fun announce(engine: SyncEngine, paths: List<String>) = engine.notifyFilesAdded(paths)
}
