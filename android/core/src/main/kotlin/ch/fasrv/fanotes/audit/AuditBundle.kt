package ch.fasrv.fanotes.audit

import ch.fasrv.fanotes.json.JsonLimits
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.InputStream
import java.io.OutputStream
import java.util.zip.GZIPInputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * One file with what the audit needs of this device, for the owner to hand over: a ZIP with `bundle.json` (what is in it), the
 * lines of the journal as the desktop writes them, and the [parts] the app gives (state of the sync, storage, …). It holds
 * pseudonyms; names only when the app was asked for them and says so with `names`. Everything passes [AuditRedactor] once more.
 */
object AuditBundle {
    const val FORMAT = "fanotes-audit"

    /** Before packing. The newest lines come first when there is no room for all. */
    const val MAX_JOURNAL_BYTES = 16L * 1024 * 1024
    const val MAX_PART_CHARS = 4 * 1024 * 1024
    private val PART = Regex("[a-z][a-z0-9-]{0,39}")
    private val LINE_LIMITS = JsonLimits(maxDepth = 6, maxNodes = 400)

    /** Writes the ZIP into [out], which stays open. Waits for the disk: never on the main thread. Gives what `bundle.json` says. */
    fun write(out: OutputStream, journal: AuditJournal, app: JsonValue.Obj, parts: Map<String, JsonValue>, names: Boolean, at: Long = System.currentTimeMillis()): JsonValue.Obj = journal.onOwnThread {
        val redactor = journal.redactor
        val zip = ZipOutputStream(out)
        val left = mutableListOf<JsonValue>()
        fun put(name: String, text: String) { zip.putNextEntry(ZipEntry(name)); zip.write(text.toByteArray()); zip.closeEntry() }

        val files = journal.files()
        var room = MAX_JOURNAL_BYTES
        // Of a packed file nobody knows how large it is: it may take what is left and is then cut.
        val texts = files.asReversed().mapNotNull { file ->
            if (room <= 0) return@mapNotNull null
            val bytes = try { file.inputStream().use { raw -> (if (file.name.endsWith(".gz")) GZIPInputStream(raw) else raw).upTo(room) } } catch (_: java.io.IOException) { return@mapNotNull null }
            room -= bytes.size
            file.name.removeSuffix(".gz") to bytes
        }
        if (texts.size < files.size || room <= 0) left += jsonString("older-lines")
        var lines = 0
        var dropped = 0
        for ((name, bytes) in texts.asReversed()) {
            put("journal/$name", buildString {
                for (line in bytes.toString(Charsets.UTF_8).split('\n')) {
                    if (line.isEmpty()) continue
                    val clean = redactor.text(line)
                    val whole = try { parseJson(clean, LINE_LIMITS) is JsonValue.Obj } catch (_: IllegalArgumentException) { false }
                    if (whole) { append(clean).append('\n'); lines += 1 } else dropped += 1
                }
            })
        }
        for ((name, value) in parts) {
            require(PART.matches(name)) { "Not a name of a part." }
            val text = redactor.value(value).stringify()
            if (text.length <= MAX_PART_CHARS) put("$name.json", text) else left += jsonString(name)
        }
        val about = jsonObject(
            "format" to jsonString(FORMAT), "what" to jsonString("bundle"), "v" to jsonNumber(1.0), "at" to jsonNumber(at.toDouble()), "names" to jsonBool(names), "app" to redactor.value(app),
            "lines" to jsonNumber(lines.toDouble()), "dropped" to jsonNumber(dropped.toDouble()), "parts" to jsonArray(*parts.keys.map(::jsonString).toTypedArray()), "leftOut" to JsonValue.Arr(left),
        )
        put("bundle.json", about.stringify())
        zip.finish()
        zip.flush()
        about
    }

    private fun InputStream.upTo(limit: Long): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (out.size() < limit) {
            val read = read(buffer, 0, minOf(buffer.size.toLong(), limit - out.size()).toInt())
            if (read < 0) break
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }
}
