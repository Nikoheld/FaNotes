package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.toJson
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStreamWriter

/**
 * Edits that could not be saved into the vault (the note grew past what any reader accepts) are kept here, in the
 * app's own storage, never in the vault: one file per note, `<sha1 of path>.json`, replaced on every write. It is
 * plain JSON (`fanotes-recovery-v1`: path, savedAt, markdown, ink), written one stroke at a time so even a page that
 * is too large for a note file is stored, and replaced atomically, so it is either the previous or the new copy.
 */
class NoteRecovery(private val dir: File) {
    fun fileFor(path: String): File = File(dir, sha1Hex(normalize(path)) + ".json")

    /** Writes the edit of [path]; returns the file. Throws when the device cannot store it. */
    fun write(path: String, markdown: String, document: InkDocument, savedAt: String): File {
        dir.mkdirs()
        val target = fileFor(path)
        val temp = File(dir, target.name + ".tmp")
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
            writer.write("]}}\n")
            writer.flush()
            stream.fd.sync()
        }
        if (!temp.renameTo(target)) {
            temp.delete()
            throw java.io.IOException("Could not store the recovery copy")
        }
        return target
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
