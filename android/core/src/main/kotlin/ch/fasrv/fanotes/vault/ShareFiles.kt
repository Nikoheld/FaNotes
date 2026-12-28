package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD

/**
 * What a link takes from a loose note: [files] (archive entry -> vault path) are the only ones it reads. [inkLeftOut]: handwriting of
 * the name stays out that is a PDF's or may be this PDF's own, and the owner is told. [shared]: a PDF and a text note have the name.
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
 * one name share `X.famd`: whose it is, 11.3 says ([famdName]), and who takes it into a link, the table of 11.6. In doubt the text
 * note does, as it shows it. Throws for a text note while a file of the name cannot be read: nothing of it is sent then.
 * [awaited] as for [famdOwner].
 */
fun shareFilesOf(io: VaultIo, main: String, awaited: Collection<String> = emptyList()): ShareFiles {
    val files = looseContentFiles(io, main)
    if (main.endsWith(FAMD_EXTENSION, ignoreCase = true)) return ShareFiles(files)
    fun with(famd: String) = if (files[ENTRY_NOTE_FAMD] == famd) files else files + (ENTRY_NOTE_FAMD to famd)
    val without = files - ENTRY_NOTE_FAMD
    val name = famdName(io, main, awaited, onlyAsked = true)
        ?: return companionPath(main, FAMD_EXTENSION).let { ShareFiles(if (io.exists(it)) with(it) else without) }
    val answer = name.answer
    val pdf = main.endsWith(".pdf", ignoreCase = true)
    if (!pdf && answer.unreadable) throw java.io.IOException("Whose handwriting the name of $main has cannot be read")
    val famd = name.famd
    if (famd != null && (if (pdf) name.goesWithPdf() else name.goesWithNote(main))) return ShareFiles(with(famd), shared = true)
    val leftOut = if (pdf) answer.unreadable || answer.owner == FamdSide.UNCLEAR && name.holdsMarks else answer.owner == FamdSide.PDF && name.holdsMarks
    return ShareFiles(without, inkLeftOut = leftOut, shared = true, famdStays = famd != null || answer.unreadable)
}

/** Whether [taken] still holds for [main] after its files were read: the handwriting can have changed hands meanwhile, or come only then. */
fun stillTaken(io: VaultIo, main: String, taken: ShareFiles, awaited: Collection<String> = emptyList()): Boolean {
    if (taken.shared) return shareFilesOf(io, main, awaited) == taken
    if (main.endsWith(FAMD_EXTENSION, ignoreCase = true)) return true
    val others = if (main.endsWith(".pdf", ignoreCase = true)) listOf(".md", ".markdown", ch.fasrv.fanotes.fanote.FANOTE_EXTENSION) else listOf(".pdf")
    return others.none { io.exists(companionPath(main, it)) } && (ENTRY_NOTE_FAMD in taken.files || !io.exists(companionPath(main, FAMD_EXTENSION)))
}
