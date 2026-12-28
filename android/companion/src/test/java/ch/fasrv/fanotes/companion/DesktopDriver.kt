package ch.fasrv.fanotes.companion

import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/** The desktop app's sync, on the repository's own server, as a second device: see fanotes/scripts/cross-client-sync-driver.mjs. */
internal class DesktopDriver(root: File) : AutoCloseable {
    private val process = ProcessBuilder("node", "scripts/cross-client-sync-driver.mjs")
        .directory(File(root, "fanotes"))
        .redirectError(ProcessBuilder.Redirect.INHERIT)
        .start()
    private val lines = LinkedBlockingQueue<String>()
    private var next = 1
    val origin: String

    init {
        Thread { process.inputStream.bufferedReader().forEachLine { lines.put(it) } }.apply { isDaemon = true }.start()
        origin = read { it.optBoolean("ready") }.getString("origin")
    }

    private fun read(wanted: (JSONObject) -> Boolean): JSONObject {
        while (true) {
            val line = lines.poll(120, TimeUnit.SECONDS) ?: error("the desktop driver did not answer")
            val parsed = runCatching { JSONObject(line) }.getOrNull() ?: continue
            if (wanted(parsed)) return parsed
        }
    }

    fun call(op: String, vararg args: Pair<String, Any?>): JSONObject {
        val id = next++
        val request = JSONObject().put("id", id).put("op", op)
        for ((key, value) in args) request.put(key, value)
        process.outputStream.write((request.toString() + "\n").toByteArray())
        process.outputStream.flush()
        val answer = read { it.optInt("id", -1) == id && it.has("ok") }
        check(answer.getBoolean("ok")) { "desktop $op failed: ${answer.optString("error")}" }
        return answer.optJSONObject("result") ?: JSONObject()
    }

    override fun close() {
        runCatching { call("exit") }
        if (!process.waitFor(20, TimeUnit.SECONDS)) process.destroyForcibly()
    }
}
