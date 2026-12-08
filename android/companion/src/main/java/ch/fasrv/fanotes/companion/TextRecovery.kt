package ch.fasrv.fanotes.companion

import java.io.File
import java.io.FileOutputStream

/** Keeps the text of a plain-text file that could not be saved when its page closed, in the app's own storage (never the vault). */
class TextRecovery(private val dir: File) {
    fun fileFor(path: String): File = File(dir, ch.fasrv.fanotes.vault.sha1Hex(path.trim('/')) + ".txt")

    /** Replaces the copy of [path] atomically; throws when the device cannot store it. */
    fun write(path: String, text: String): File {
        dir.mkdirs()
        val target = fileFor(path)
        val temp = File(dir, target.name + ".tmp")
        FileOutputStream(temp).use { it.write(text.toByteArray(Charsets.UTF_8)); it.fd.sync() }
        if (!temp.renameTo(target)) { temp.delete(); throw java.io.IOException("Could not store the recovery copy") }
        return target
    }

    fun read(path: String): String? = fileFor(path).takeIf { it.isFile }?.readText(Charsets.UTF_8)
}
