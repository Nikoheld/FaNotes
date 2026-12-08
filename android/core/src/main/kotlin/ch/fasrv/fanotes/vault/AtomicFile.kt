package ch.fasrv.fanotes.vault

import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * Replaces [target] with what [write] produces, all or nothing: the bytes go to a sibling temp file that is synced to
 * disk, then moved over the target. A crash, a full disk or an exception in [write] leaves the previous file untouched
 * (a plain `writeText` truncates first, so a crash in the middle lost the whole file).
 */
fun writeFileAtomically(target: File, write: (OutputStream) -> Unit) {
    target.absoluteFile.parentFile?.mkdirs()
    val temp = File(target.absoluteFile.parentFile, ".${target.name}.${System.nanoTime()}.tmp")
    try {
        FileOutputStream(temp).use { stream ->
            write(stream)
            stream.flush()
            stream.fd.sync()
        }
        try {
            Files.move(temp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    } catch (error: Throwable) {
        runCatching { temp.delete() }
        throw error
    }
}

fun writeFileAtomically(target: File, bytes: ByteArray) = writeFileAtomically(target) { it.write(bytes) }
