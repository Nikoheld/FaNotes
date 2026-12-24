package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.toJson
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStreamWriter

/**
 * Edits that could not be saved into the vault (the note grew past what any reader accepts) are kept here, in the
 * app's own storage, never in the vault. A writer has either the one file of the note, `<sha1 of path>.json`, or a
 * file of its own for each time the note is opened ([newFile]), so that a later failure never replaces earlier work.
 * It is plain JSON (`fanotes-recovery-v1`: path, savedAt, markdown, ink, payload), written one stroke at a time so even
 * a page that is too large for a note file is stored, and replaced atomically, so it is either the previous or the new
 * copy. `path` and `savedAt` always come first: a list of the copies needs only the start of each file. `payload` (the
 * note's other data: text boxes, links, study marks) is missing in copies of older versions.
 */
class NoteRecovery(private val dir: File) {
    fun fileFor(path: String): File = File(dir, sha1Hex(normalize(path)) + ".json")

    /** A name no other copy has, for the edits of [path] from now on. Nothing is written yet. */
    fun newFile(path: String): File = File(dir, "${sha1Hex(normalize(path))}-${java.util.UUID.randomUUID()}.json")

    /**
     * Writes the edit of [path] to [target]; returns the file. Throws when the device cannot store it. [payload] is the
     * note's payload; the ink in it is left out, [document] holds the current one. What of it cannot be written (too
     * large, no memory) never costs the strokes and the text: the copy then holds only the text boxes, or none of it,
     * and [onPartial] hears that something is missing.
     */
    fun write(
        path: String,
        markdown: String,
        document: InkDocument,
        savedAt: String,
        payload: JsonValue.Obj? = null,
        target: File = fileFor(path),
        onPartial: () -> Unit = {},
    ): File {
        dir.mkdirs()
        // Made before the file is opened: from here on only the text and the strokes can fail.
        val rest = payload?.let { all ->
            jsonOrNull(all) { it != "ink" } ?: run {
                onPartial()
                jsonOrNull(all) { it == "textFields" || it == "textFieldTombstones" }
            }
        }
        val temp = File(dir, target.name + ".tmp")
        // A full disk leaves no half copy behind to take more of it.
        try {
            FileOutputStream(temp).use { stream ->
                val writer = OutputStreamWriter(stream.buffered(), Charsets.UTF_8)
                writer.write("{\"format\":\"$FORMAT\",\"path\":")
                writer.write(escapeJson(normalize(path)))
                writer.write(",\"savedAt\":")
                writer.write(escapeJson(savedAt))
                writer.write(",\"markdown\":")
                writer.write(escapeJson(markdown))
                writer.write(",\"ink\":")
                val frame = document.copy(strokes = emptyList(), opaqueStrokes = emptyList()).toJson()
                frame.fields.remove("strokes")
                val head = frame.stringify()
                writer.write(head, 0, head.length - 1)
                writer.write(if (frame.fields.isEmpty()) "\"strokes\":[" else ",\"strokes\":[")
                var first = true
                for (stroke in document.strokes) {
                    if (!first) writer.write(",")
                    first = false
                    writer.write(stroke.toJson().stringify())
                }
                for (opaque in document.opaqueStrokes) {
                    if (!first) writer.write(",")
                    first = false
                    writer.write(opaque.raw.stringify())
                }
                writer.write("]}")
                if (rest != null) {
                    writer.write(",\"payload\":")
                    writer.write(rest)
                }
                writer.write("}\n")
                writer.flush()
                stream.fd.sync()
            }
        } catch (error: Throwable) {
            temp.delete()
            throw error
        }
        if (!temp.renameTo(target)) {
            temp.delete()
            throw java.io.IOException("Could not store the recovery copy")
        }
        return target
    }

    private fun jsonOrNull(payload: JsonValue.Obj, keep: (String) -> Boolean): String? = try {
        val part = JsonValue.Obj()
        for ((key, value) in payload.fields) if (keep(key)) part.fields[key] = value
        part.stringify()
    } catch (_: Exception) {
        null
    } catch (_: OutOfMemoryError) {
        null
    }

    fun exists(path: String): Boolean = fileFor(path).isFile

    /** The edit was saved into the vault after all: its recovery copy is no longer needed. */
    fun clear(path: String) {
        fileFor(path).delete()
    }

    companion object {
        const val FORMAT = "fanotes-recovery-v1"
    }
}
