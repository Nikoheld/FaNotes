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

    /** The kept texts on this device. A copy is named after a hash of its file's path (see [fileFor]), not the path. */
    fun list(): List<File> = dir.listFiles().orEmpty().filter { it.isFile && it.name.endsWith(".txt") }

    /** Deletes exactly the copy the user saw. False: it holds other text by now, or could not be deleted. */
    fun delete(file: File, size: Long, modifiedAt: Long): Boolean {
        if (file.parentFile != dir) return false
        if (!file.exists()) return true
        if (file.length() != size || file.lastModified() != modifiedAt) return false
        return file.delete()
    }
}
