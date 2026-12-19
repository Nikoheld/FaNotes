package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.DIR_ASSETS
import ch.fasrv.fanotes.fanote.DIR_PICTURES
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import java.io.File
import java.io.InputStream

/*
 * What a power cut leaves of a working copy (FanoteWorkspace), told apart from edits.
 *
 * The files of a working copy are unpacked without syncing each one (hundreds of them would make opening slow), while
 * session.json is synced. After a power cut or a forced restart such a file can be empty, short, zeroed in whole blocks
 * or missing. Nothing is lost by that, because the archive still holds it, as long as the remains are not packed as an
 * edit. Saves of the app are synced before they replace a file, so they never look like this.
 *
 * A file only counts as lost when it holds no byte that its original does not hold as well (or nothing but zeros).
 */

internal enum class LeftoverVerdict { EDIT, LOST, UNCLEAR }

private const val BLOCK = 4096

/** Empty, or nothing but zero bytes. */
private fun isBlank(file: File): Boolean = file.inputStream().use { input ->
    val buffer = ByteArray(64 * 1024)
    while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        for (i in 0 until n) if (buffer[i] != 0.toByte()) return false
    }
    true
}

/** Entries the app never leaves blank: without ink, note.famd is still a page; a removed picture is deleted. */
private fun neverBlank(name: String) = name == ENTRY_NOTE_FAMD || name == ENTRY_SIDE_PAGES || name == ENTRY_DOCUMENT_PDF ||
    name.startsWith(DIR_PICTURES) || name.startsWith(DIR_ASSETS)

private enum class Remains { HOLES, SHORT }

/** How much of [original] is left in [file]: its beginning, the whole with zeroed blocks, or null for anything else. */
private fun remainsOf(file: File, original: InputStream): Remains? {
    val left = ByteArray(BLOCK)
    val right = ByteArray(BLOCK)
    var holes = false
    file.inputStream().buffered().use { input ->
        while (true) {
            val n = readFully(input, left)
            if (n == 0) break
            if (readFully(original, right) < n) return null
            val from = (0 until n).firstOrNull { left[it] != right[it] } ?: continue
            for (i in from until n) if (left[i] != 0.toByte()) return null
            holes = true
        }
    }
    return if (holes) Remains.HOLES else Remains.SHORT
}

private fun readFully(input: InputStream, into: ByteArray): Int {
    var total = 0
    while (total < into.size) {
        val n = input.read(into, total, into.size - total)
        if (n < 0) break
        total += n
    }
    return total
}

/**
 * What an entry that is not the one the note was opened with is. [file] is null when it is missing; [stamp] is its
 * "size:mtime:sha256" from session.json, null when the app wrote or removed the file since (or it is new); [original]
 * opens the bytes the entry was opened with, or gives null when the archive does not hold them (any more).
 */
internal fun judgeLeftover(name: String, file: File?, stamp: String?, original: () -> InputStream?): LeftoverVerdict {
    if (file == null) return if (stamp != null) LeftoverVerdict.LOST else LeftoverVerdict.EDIT
    val blank = isBlank(file)
    if (blank && neverBlank(name)) return LeftoverVerdict.LOST
    val parts = stamp?.split(':') ?: return LeftoverVerdict.EDIT
    if (file.lastModified() > (parts.getOrNull(1)?.toLongOrNull() ?: 0L)) return LeftoverVerdict.EDIT
    if (file.inputStream().use { streamSha256(it).first } == parts.last()) return LeftoverVerdict.EDIT
    if (blank) return LeftoverVerdict.LOST
    return if (original()?.use { remainsOf(file, it) } != null) LeftoverVerdict.LOST else LeftoverVerdict.UNCLEAR
}
