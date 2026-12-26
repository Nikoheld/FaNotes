package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File

/**
 * Edits of the task list and the calendar that are not in the vault yet, because the file changed at every try. They lie in
 * the app's own storage, one file each and apart for every vault, until they are merged. So they outlive the app being ended.
 */
class ListEditStore(private val dir: File) {
    /** [text] is the whole list with the edit, [base] the file text it was made from (null: there was none). */
    class Edit(val file: File, val base: String?, val text: String)

    private fun folder(vaultId: String) = File(dir, sha1Hex(vaultId))

    /** Written at once and whole. Throws when the device cannot store it. */
    fun keep(vaultId: String, path: String, base: String?, text: String): File {
        val folder = folder(vaultId).apply { mkdirs() }
        val json = JsonValue.Obj().also {
            it.put("path", jsonString(path))
            if (base != null) it.put("base", jsonString(base))
            it.put("text", jsonString(text))
        }
        // The name says the order: the oldest edit is merged first.
        val target = File(folder, "%015d-%s.json".format(java.util.Locale.ROOT, System.currentTimeMillis(), java.util.UUID.randomUUID()))
        writeFileAtomically(target, json.stringify().encodeToByteArray())
        return target
    }

    /** What waits for the list [path], the oldest first. A file that cannot be read is left where it is. */
    fun waiting(vaultId: String, path: String): List<Edit> = folder(vaultId).listFiles().orEmpty()
        .filter { it.name.endsWith(".json") }.sortedBy { it.name }.mapNotNull { file ->
            val json = runCatching { parseJson(file.readText()) as? JsonValue.Obj }.getOrNull() ?: return@mapNotNull null
            val text = json.string("text") ?: return@mapNotNull null
            if (json.string("path") == path) Edit(file, json.string("base"), text) else null
        }

    /** The edit is in the vault now, or a newer one holds it. */
    fun done(file: File) {
        file.delete()
    }
}
