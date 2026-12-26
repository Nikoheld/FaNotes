package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.RecoveredWork
import ch.fasrv.fanotes.famd.readRecoveredWork
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.toJson
import ch.fasrv.fanotes.json.ByteJsonReader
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
 * note's other data: text boxes, links, study marks) is missing in copies of older versions, and so are `noteCreated` and
 * `pdfSha256`, which say which note it was ([NoteMark]). An older version of the app passes over them.
 */
class NoteRecovery(private val dir: File) {
    fun fileFor(path: String): File = File(dir, sha1Hex(normalize(path)) + ".json")

    /** A name no other copy has, for the edits of [path] from now on. Nothing is written yet. */
    fun newFile(path: String): File = File(dir, "${sha1Hex(normalize(path))}-${java.util.UUID.randomUUID()}.json")

    /**
     * The name for the work with the hashes [content] found in the working copy [folder] of [path]. The same work always has the
     * same one; other work, also of a later working copy in a folder of that name, has its own and never replaces it.
     */
    fun keptFile(path: String, folder: String, content: List<String>): File =
        File(dir, "${sha1Hex(normalize(path))}-${sha1Hex((listOf(folder) + content).joinToString("\n"))}.json")

    /**
     * Writes the edit of [path] to [target]; returns the file. Throws when the device cannot store it. [payload] is the
     * note's payload; the ink in it is left out, [document] holds the current one. What of it cannot be written (too
     * large, no memory) never costs the strokes and the text: the copy then holds only the text boxes, or none of it,
     * and [onPartial] hears that something is missing. [mark] says which note this is; [addPdfHash] completes it later.
     */
    fun write(
        path: String,
        markdown: String,
        document: InkDocument,
        savedAt: String,
        payload: JsonValue.Obj? = null,
        target: File = fileFor(path),
        mark: NoteMark? = null,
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
                if (mark != null) writer.write(mark.fields())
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
        if (!synchronized(replacing) { temp.renameTo(target) }) {
            temp.delete()
            throw java.io.IOException("Could not store the recovery copy")
        }
        return target
    }

    /**
     * Puts the [sha256] of the note's PDF into the copy [file], in the room [write] left for it. The copy is whole before
     * and after, and its size and time stay, so it is still the one a list shows. False when it is gone or has no room.
     */
    fun addPdfHash(file: File, sha256: String): Boolean {
        if (!NoteMark.isHash(sha256) || file.parentFile != dir) return false
        return try {
            synchronized(replacing) {
                val time = file.lastModified()
                // Never made anew: the copy may have been deleted meanwhile.
                java.nio.channels.FileChannel.open(file.toPath(), java.nio.file.StandardOpenOption.READ, java.nio.file.StandardOpenOption.WRITE).use { channel ->
                    val head = ByteArray(minOf(channel.size(), HEAD_BYTES.toLong()).toInt())
                    val buffer = java.nio.ByteBuffer.wrap(head)
                    while (buffer.hasRemaining() && channel.read(buffer) >= 0) Unit
                    val at = NoteMark.hashAt(head.toString(Charsets.ISO_8859_1))
                    if (at < 0) return false
                    val hash = java.nio.ByteBuffer.wrap(sha256.toByteArray(Charsets.ISO_8859_1))
                    while (hash.hasRemaining()) channel.write(hash, at.toLong() + hash.position())
                }
                file.setLastModified(time)
            }
            true
        } catch (_: java.io.IOException) {
            false
        }
    }

    private val replacing = Any()

    private fun jsonOrNull(payload: JsonValue.Obj, keep: (String) -> Boolean): String? = try {
        val part = JsonValue.Obj()
        for ((key, value) in payload.fields) if (keep(key)) part.fields[key] = value
        part.stringify()
    } catch (_: Exception) {
        null
    } catch (_: OutOfMemoryError) {
        null
    }

    /**
     * The copies on this device, newest first. Only the start and the last two bytes of each file are read. A damaged
     * or cut-off copy is listed as well ([RecoveryCopy.complete] is false), as is the unfinished file of a write that
     * was interrupted. A write that may still be running is left out.
     */
    fun list(now: Long = System.currentTimeMillis()): List<RecoveryCopy> =
        dir.listFiles().orEmpty()
            .filter { it.isFile && (it.name.endsWith(".json") || (it.name.endsWith(".json.tmp") && now - it.lastModified() > WRITING_MS)) }
            .map(::describe)
            .sortedByDescending { it.modifiedAt }

    private fun describe(file: File): RecoveryCopy {
        val size = file.length()
        val modified = file.lastModified()
        val head = JsonValue.Obj()
        var complete = false
        try {
            java.io.RandomAccessFile(file, "r").use { input ->
                val start = ByteArray(minOf(size, HEAD_BYTES.toLong()).toInt())
                input.readFully(start)
                // The newline is written last of all, and none stands inside the JSON.
                if (size >= 2) {
                    input.seek(size - 2)
                    complete = input.read() == '}'.code && input.read() == '\n'.code
                }
                try {
                    val reader = ByteJsonReader(start, 0, start.size)
                    reader.expect('{')
                    var first = true
                    while (reader.nextMember(first)) {
                        first = false
                        val key = reader.readKey()
                        if (key != "format" && key != "path" && key != "savedAt") break
                        head.fields[key] = reader.readValue(2)
                    }
                } catch (_: Exception) {
                    // Damaged at its very start: listed without what could not be read.
                }
            }
        } catch (_: java.io.IOException) {
            complete = false
        }
        val path = head.string("path")?.takeIf { it.isNotBlank() }
        return RecoveryCopy(file, path, head.string("savedAt"), size, modified, complete && path != null && head.string("format") == FORMAT)
    }

    /** All of the work in [copy]; of a damaged one the part before the fault. Throws when the file cannot be read. */
    fun read(copy: RecoveryCopy): RecoveredWork {
        if (copy.file.length() > Int.MAX_VALUE - 64L) throw OutOfMemoryError("recovery copy of ${copy.file.length()} bytes")
        return readRecoveredWork(copy.file.readBytes(), copy.path?.let(::titleOf).orEmpty())
    }

    /** Deletes exactly the copy the user saw. False: the file holds other work by now, or could not be deleted. */
    fun delete(copy: RecoveryCopy): Boolean {
        val file = copy.file
        if (file.parentFile != dir) return false
        if (!file.exists()) return true
        if (file.length() != copy.size || file.lastModified() != copy.modifiedAt) return false
        return file.delete()
    }

    fun exists(path: String): Boolean = fileFor(path).isFile

    /** The edit was saved into the vault after all: its recovery copy is no longer needed. */
    fun clear(path: String) {
        fileFor(path).delete()
    }

    companion object {
        const val FORMAT = "fanotes-recovery-v1"

        /** Enough for `format`, `path` and `savedAt`, which come first. */
        private const val HEAD_BYTES = 32 * 1024

        /** An unfinished file older than this belongs to a write that was interrupted. */
        private const val WRITING_MS = 10 * 60_000L
    }
}

/** One copy in the list. [path] and [savedAt] are null when the start of the file is damaged. */
data class RecoveryCopy(
    val file: File,
    val path: String?,
    val savedAt: String?,
    val size: Long,
    val modifiedAt: Long,
    /** False: the file is cut off or damaged at its start or end. */
    val complete: Boolean,
)

/** `1 KB`, `340 KB`, `12.4 MB`: never less than 1 KB. */
fun recoverySizeLabel(bytes: Long): String {
    val kb = Math.round(bytes / 1024.0).coerceAtLeast(1)
    return if (kb < 1024) "$kb KB" else String.format(java.util.Locale.ROOT, "%.1f MB", bytes / (1024.0 * 1024.0))
}

fun recoveryDeleteMessage(name: String, size: Long, translate: (String) -> String = { it }): String =
    ch.fasrv.fanotes.desk.chromeFormat("Sicherungskopie von „{1}“ ({2}) löschen? Die Arbeit darin ist dann weg.", name, recoverySizeLabel(size), translate = translate)
