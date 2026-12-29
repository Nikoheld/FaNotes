package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD

/**
 * What a link takes from a loose note: [files] (archive entry -> vault path) are the only ones it reads. [inkLeftOut]: handwriting of
 * the name stays out of this text note's link because it is the PDF's, and the owner is told. [shared]: a PDF and a text note have the name.
 */
data class ShareFiles(
    val files: Map<String, String>,
    val inkLeftOut: Boolean = false,
    val shared: Boolean = false,
    /** There is a `.famd` of the name, and it is not in [files]. */
    val famdStays: Boolean = false,
) {
    /** The handwriting to read: the `.famd` in [files]. Where none is here, its own place: the reader finds out whether some is still to come. */
    fun sidecar(main: String): String? = files[ENTRY_NOTE_FAMD] ?: if (famdStays) null else companionPath(main.trim('/'), FAMD_EXTENSION)
}

/**
 * The files a link of the note at [main] takes. The one place that says so: the proof and the upload both ask it. A PDF and texts of
 * one name share `X.famd`: whose it is, 11.3 says ([famdName]). It stays out only where it is certainly another one's, as in the
 * computer and web app (`shareOwner.ts`): while it is unclear, a PDF shows it too, so its link does (11.6 has "alone" there, for when
 * the PDF does not show it any more). Throws while a file of the name cannot be read or the `.famd` is damaged: nothing is sent then.
 * [awaited] as for [famdOwner]. A PDF that is an archive already counts too ([inkLeftToConvertedPdf]).
 */
fun shareFilesOf(io: VaultIo, main: String, awaited: Collection<String> = emptyList()): ShareFiles {
    if (main.endsWith(FAMD_EXTENSION, ignoreCase = true)) return ShareFiles(mapOf(ENTRY_NOTE_FAMD to main))
    // An archive has its own handwriting: a loose `.famd` of its name never goes along, not even in doubt.
    if (isFanotePath(main)) return ShareFiles(mapOf(ENTRY_NOTE_MD to main), famdStays = true)
    val pdf = main.endsWith(".pdf", ignoreCase = true)
    val name = famdName(io, main, awaited, onlyAsked = true)
    // Of a damaged file the last good state stays in the link (11.6), whoever shows it.
    if (name?.damaged == true && name.answer.owner == FamdSide.UNCLEAR && !name.answer.unreadable) throw java.io.IOException(FAMD_DAMAGED_SHARE_MESSAGE)
    val files = looseContentFiles(io, main, name)
    fun with(famd: String) = if (files[ENTRY_NOTE_FAMD] == famd) files else files + (ENTRY_NOTE_FAMD to famd)
    val without = files - ENTRY_NOTE_FAMD
    if (name == null) {
        val famd = companionPath(main, FAMD_EXTENSION)
        if (!io.exists(famd)) return ShareFiles(without)
        // The PDF of the name can be an archive by now, and the file still be its handwriting.
        val inkLeftOut = (if (pdf) null else inkLeftToConvertedPdf(io, main, famd)) ?: return ShareFiles(with(famd))
        return ShareFiles(without, inkLeftOut = inkLeftOut, famdStays = true)
    }
    val answer = name.answer
    val famd = name.famd ?: return ShareFiles(without, shared = true)
    // Certainly another one's. While it is unclear, it goes along with both: the PDF still shows it too.
    val another = when (answer.owner) {
        FamdSide.NOTE -> pdf || !name.goesWithNote(main)
        FamdSide.PDF -> !pdf
        FamdSide.UNCLEAR -> false
    }
    if (!another) return ShareFiles(with(famd), shared = true)
    return ShareFiles(without, inkLeftOut = answer.owner == FamdSide.PDF && name.holdsMarks, shared = true, famdStays = true)
}

/** Whether [taken] still holds for [main] after its files were read: the handwriting can have changed hands meanwhile, or come only then. */
fun stillTaken(io: VaultIo, main: String, taken: ShareFiles, awaited: Collection<String> = emptyList()): Boolean {
    if (taken.shared) return shareFilesOf(io, main, awaited) == taken
    if (main.endsWith(FAMD_EXTENSION, ignoreCase = true) || isFanotePath(main)) return true
    val pdf = main.endsWith(".pdf", ignoreCase = true)
    val others = if (pdf) listOf(".md", ".markdown", ch.fasrv.fanotes.fanote.FANOTE_EXTENSION) else listOf(".pdf")
    if (others.any { io.exists(companionPath(main, it)) }) return false
    if (ENTRY_NOTE_FAMD !in taken.files && !taken.famdStays) return !io.exists(companionPath(main, FAMD_EXTENSION))
    // A text with a `.famd` beside a converted PDF: the archive or the file can have come, gone or changed.
    return if (!pdf && (taken.famdStays || convertedPdfNameBeside(io, main))) shareFilesOf(io, main, awaited) == taken else true
}
