package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FanoteArchive
import ch.fasrv.fanotes.fanote.FanoteEntryRecord
import ch.fasrv.fanotes.fanote.fanoteContentHash

/*
 * Proof that an archive was made from the very files a note had before its conversion: the conversion copies their
 * bytes into the entries, so the hashes are equal as long as nobody edited either side. Dates, names and the alias
 * list cannot tell this, another note can have all of them. The pictures and ink records a note names by id are left
 * out: the files compared here already name them.
 */

private val CONTENT_ENTRIES = listOf(ENTRY_NOTE_MD, ENTRY_NOTE_FAMD, ENTRY_DOCUMENT_PDF, ENTRY_SIDE_PAGES)

/** The `.famd` mirrors this text, so it belongs to that note (11.3, `X.md` beside `X.pdf`). */
internal fun famdMirrors(io: VaultIo, prosePath: String, famdPath: String): Boolean {
    val prose = io.readHead(prosePath, 8 * 1024 * 1024)?.bytes?.decodeToString() ?: return false
    val famd = io.readHead(famdPath, 32 * 1024 * 1024)?.bytes?.decodeToString() ?: return false
    return famdMirrors(prose, famd)
}

/** An empty text mirrors nothing: the `.famd` of a PDF has no text either. */
internal fun famdMirrors(prose: String, famd: String): Boolean {
    fun body(text: String) = text.replace("\r\n", "\n").trim { it.isWhitespace() || it == '\uFEFF' }
    return body(prose).let { it.isNotEmpty() && body(stripFamdPayload(famd)) == it }
}

/**
 * The files of the unconverted note at [main] that hold what a link sends: archive entry -> vault path. Where a PDF and a
 * note share the name, the `.famd` goes with the one it belongs to (11.3); a note keeps it in doubt. [awaited] as for
 * [famdOwner]. Throws for a note whose files cannot be read: nothing of it is sent then.
 */
fun looseContentFiles(io: VaultIo, main: String, awaited: Collection<String> = emptyList()): Map<String, String> =
    looseContentFiles(io, main, if (main.endsWith(FAMD_EXTENSION, true)) null else famdName(io, main, awaited, onlyAsked = true))

/** [looseContentFiles] with the answer [name] the caller has already; null where 11.3 does not ask. */
internal fun looseContentFiles(io: VaultIo, main: String, name: FamdName?): Map<String, String> {
    val lower = main.lowercase()
    val stem = main.substringBeforeLast('.')
    val famd = "$stem$FAMD_EXTENSION"
    val files = LinkedHashMap<String, String>()
    when {
        lower.endsWith(FAMD_EXTENSION) -> files[ENTRY_NOTE_FAMD] = main
        lower.endsWith(".pdf") -> {
            // What cannot be read or is damaged is not sent, and neither is the PDF without it.
            if (name?.answer?.unreadable == true) throw java.io.IOException(FAMD_UNREADABLE_MESSAGE)
            if (name?.damaged == true && name.answer.owner == FamdSide.UNCLEAR) throw java.io.IOException(FAMD_DAMAGED_SHARE_MESSAGE)
            files[ENTRY_DOCUMENT_PDF] = main
            if (name == null) { if (io.exists(famd)) files[ENTRY_NOTE_FAMD] = famd }
            else if (name.goesWithPdf()) files[ENTRY_NOTE_FAMD] = name.famd!!
            pdfSidePagesPath(main).takeIf(io::exists)?.let { files[ENTRY_SIDE_PAGES] = it }
        }
        else -> {
            files[ENTRY_NOTE_MD] = main
            if (name == null) { if (io.exists(famd)) files[ENTRY_NOTE_FAMD] = famd }
            else {
                if (name.answer.unreadable) throw java.io.IOException(FAMD_UNREADABLE_MESSAGE)
                if (name.goesWithNote(main)) {
                    if (name.damaged) throw java.io.IOException(FAMD_DAMAGED_SHARE_MESSAGE)
                    files[ENTRY_NOTE_FAMD] = name.famd!!
                }
            }
        }
    }
    return files
}

/** Size and time of [files], so they are hashed again only after a change; empty when the vault cannot say. */
fun contentStamp(io: VaultIo, files: Map<String, String>): String {
    val parts = files.values.map { path ->
        val time = io.mtime(path)
        if (time <= 0) return ""
        "$path:${io.size(path)}:$time"
    }
    return parts.joinToString("|")
}

/** SHA-256 of one file's bytes; null when it cannot be read. */
fun fileSha256(io: VaultIo, path: String): String? =
    runCatching { io.openInput(path)?.use { streamSha256(it).first } }.getOrNull()

/** One value for the bytes of [files]; null when one of them cannot be read. */
fun looseContentProof(io: VaultIo, files: Map<String, String>, hashOf: (String) -> String? = { fileSha256(io, it) }): String? =
    fanoteContentHash(files.mapValues { FanoteEntryRecord(hashOf(it.value) ?: return null, 0) })

/** The same value for the entries the archive at [path] holds now; null when it cannot be read or holds none. */
fun archiveContentProof(io: VaultIo, path: String): String? =
    runCatching { openVaultFanote(io, path)?.use(::contentProofOf) }.getOrNull()

internal fun contentProofOf(archive: FanoteArchive): String? {
    val records = CONTENT_ENTRIES.filter { it in archive.names }.associateWith { FanoteEntryRecord(archive.sha256Of(it), 0) }
    return if (records.isEmpty()) null else fanoteContentHash(records)
}

/** The same value for the working copy of an open note. */
internal fun contentProofOf(session: FanoteSession): String? {
    val folder = session.path.substringBeforeLast('/', "")
    val stem = fanoteStem(session.path).substringAfterLast('/')
    val records = CONTENT_ENTRIES.mapNotNull { name ->
        val file = legacyPathOf(name, folder, stem, session.meta.legacyExtension) ?: return@mapNotNull null
        if (!session.treeVault.exists(file)) null else name to FanoteEntryRecord(fileSha256(session.treeVault, file) ?: return null, 0)
    }.toMap()
    return if (records.isEmpty()) null else fanoteContentHash(records)
}
