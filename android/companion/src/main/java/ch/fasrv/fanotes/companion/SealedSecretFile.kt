package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import javax.crypto.AEADBadTagException

/**
 * The file behind [ConnectionSecrets]: a map of name to secret, sealed by [seal] / [unseal] (the keystore cipher).
 *
 * A write starts from what the file holds now. If the file exists but cannot be read (a transient keystore or I/O
 * error), nothing is written: replacing it with only the new entry would drop the other secrets for good. A file that
 * can never be read (the key does not open it, or it is cut short) is kept as `<name>.unreadable` and then replaced.
 */
internal class SealedSecretFile(
    private val file: File,
    private val seal: (ByteArray) -> ByteArray,
    private val unseal: (ByteArray) -> ByteArray,
) {
    private class Unreadable(val permanent: Boolean) : Exception()

    /** The stored secrets; empty when there is no file; null when the file exists but could not be read. */
    fun read(): Map<String, String>? = try { readOrThrow() } catch (_: Unreadable) { null }

    private fun readOrThrow(): Map<String, String> {
        if (!file.isFile) return emptyMap()
        val bytes = try { file.readBytes() } catch (_: Exception) { throw Unreadable(permanent = false) }
        if (bytes.size < 13) throw Unreadable(permanent = true)
        val plain = try {
            unseal(bytes)
        } catch (_: AEADBadTagException) {
            throw Unreadable(permanent = true)
        } catch (_: Exception) {
            throw Unreadable(permanent = false)
        }
        val obj = try { parseJson(plain.decodeToString()) as? JsonValue.Obj } catch (_: Exception) { null } ?: throw Unreadable(permanent = true)
        return obj.fields.mapNotNull { (key, value) -> (value as? JsonValue.Str)?.value?.let { key to it } }.toMap()
    }

    fun put(name: String, value: String?): Boolean {
        val all = try {
            readOrThrow().toMutableMap()
        } catch (error: Unreadable) {
            if (!error.permanent) return false
            runCatching { file.copyTo(File(file.parentFile, file.name + ".unreadable"), overwrite = true) }
            mutableMapOf()
        }
        if (value == null) all.remove(name) else all[name] = value
        return write(all)
    }

    private fun write(values: Map<String, String>): Boolean = try {
        if (values.isEmpty()) {
            file.delete()
        } else {
            val json = values.entries.joinToString(",", "{", "}") { (key, value) -> "${escapeJson(key)}:${escapeJson(value)}" }
            val sealed = seal(json.toByteArray())
            val temporary = File(file.parentFile, "${file.name}.tmp")
            temporary.writeBytes(sealed)
            if (!temporary.renameTo(file)) { file.writeBytes(sealed); temporary.delete() }
        }
        true
    } catch (_: Exception) {
        false
    }
}
