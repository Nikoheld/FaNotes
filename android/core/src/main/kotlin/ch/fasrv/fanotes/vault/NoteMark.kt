package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson

/**
 * Which note a recovery copy belongs to; its path alone may name another one by the time it is restored. [created] is the
 * date of its archive, null for a note that is none. [pdfSha256] is null for a note without a PDF and empty for one whose
 * PDF is not hashed yet.
 */
class NoteMark(val created: String?, val pdfSha256: String?) {
    val isPdf: Boolean get() = pdfSha256 != null

    /** The recorded hash, or null when there is none to compare. */
    val hash: String? get() = pdfSha256?.takeIf(::isHash)

    /** Right after `savedAt`, near the start of the file. The hash always has the same room, so it can be put in later. */
    internal fun fields(): String = buildString {
        if (created != null) append(",\"noteCreated\":").append(escapeJson(created))
        if (pdfSha256 != null) append(HASH_KEY).append((hash ?: "").padEnd(HASH_LENGTH)).append('"')
    }

    companion object {
        private const val HASH_LENGTH = 64
        private const val HASH_KEY = ",\"pdfSha256\":\""

        /** The mark of [note]; [pdfSha256] when an earlier [notePdfHash] of this note is known. */
        fun of(note: OpenNote, pdfSha256: String? = null): NoteMark =
            NoteMark(note.created?.takeIf(String::isNotBlank), if (note.kind == NoteKind.PDF) (pdfSha256 ?: note.pdf?.hash).orEmpty() else null)

        internal fun read(fields: JsonValue.Obj): NoteMark? {
            val created = fields.string("noteCreated")
            val pdf = fields.string("pdfSha256")
            return if (created == null && pdf == null) null else NoteMark(created, pdf?.trim())
        }

        internal fun isHash(text: String): Boolean = text.length == HASH_LENGTH && text.all { it in '0'..'9' || it in 'a'..'f' }

        /** Where the hash stands in the [head] of a copy, or -1. Quotes inside a path are escaped, so only the field itself matches. */
        internal fun hashAt(head: String): Int {
            val at = head.indexOf(HASH_KEY)
            if (at < 0 || head.indexOf(",\"markdown\":") in 0 until at) return -1
            val start = at + HASH_KEY.length
            return if (head.getOrNull(start + HASH_LENGTH) == '"') start else -1
        }
    }
}

/**
 * The SHA-256 of the PDF of [note], for [NoteRecovery.addPdfHash]. Null when [note] has none, or when the file at its path is
 * not surely this note any more: its archive has another date, or a loose PDF is not the one [note] was opened with ([OpenedPdf]). Reads a loose PDF as a whole, so never on the main thread and only after the copy is written.
 */
fun notePdfHash(io: VaultIo, note: OpenNote): String? {
    if (note.kind != NoteKind.PDF) return null
    return try {
        if (isFanotePath(note.path)) openVaultFanote(io, note.path)?.use { archive ->
            if (madeAtTheSameTime(archive.manifest.created, note.created)) archive.manifest.entries[ENTRY_DOCUMENT_PDF]?.sha256 else null
        } else if (note.pdf != null) note.pdf.remember(io, note.path) else {
            val ink = note.diskStamp?.famd ?: return null
            val hash = io.openInput(note.path)?.use { streamSha256(it).first }
            hash.takeIf { io.openInput(note.path.substringBeforeLast('.') + ch.fasrv.fanotes.famd.FAMD_EXTENSION)?.use { file -> streamSha256(file).first } == ink }
        }
    } catch (_: Exception) {
        null
    }?.lowercase()?.takeIf(NoteMark::isHash)
}

/** Whether both are dates and the same moment. Two that cannot be read prove nothing, even when their text is the same. */
internal fun madeAtTheSameTime(one: String?, other: String?): Boolean = try {
    java.time.OffsetDateTime.parse(one!!).toInstant() == java.time.OffsetDateTime.parse(other!!).toInstant()
} catch (_: Exception) {
    false
}
