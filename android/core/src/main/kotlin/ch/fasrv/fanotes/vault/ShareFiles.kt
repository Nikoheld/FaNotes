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
    /** With [inkLeftOut]: the text names a drawing of its own that is not here. The hint is [SHARE_OWN_INK_AWAY] then. */
    val ownInkAway: Boolean = false,
    /** The `.famd` stays out of this PDF's link, which shows none of it either (11.6). The hint is [SHARE_PDF_ALONE] then. */
    val pdfAlone: Boolean = false,
) {
    /** The handwriting to read: the `.famd` in [files]. Where none is here, its own place: the reader finds out whether some is still to come. */
    fun sidecar(main: String): String? = files[ENTRY_NOTE_FAMD] ?: if (famdStays) null else companionPath(main.trim('/'), FAMD_EXTENSION)
}

/** The computer app's sentence. */
const val SHARE_PDF_ALONE = "Dieses PDF wird ohne Handschrift geteilt."
/** The link shows the note's own handwriting and would lose it: it stays as it is. */
const val SHARE_KEEPS_OWN_INK = "Die Handschrift dieser Notiz ist auf diesem Gerät nicht da. Der Link zeigt sie weiter und bleibt, wie er ist."
/** The note names handwriting of its own, and only that of the PDF is here: the link goes out without any. */
const val SHARE_OWN_INK_AWAY = "Die Handschrift dieser Notiz ist auf diesem Gerät nicht da und fehlt im Link. Unter ihrem Namen liegt die Handschrift des PDFs."

/**
 * The ink id a link remembers with an upload of [taken] for the note at [main] (its `sentInk` for [shareFilesOf] next time): the
 * one the text names, when the `.famd` that went along has it, else the first of the file. Null: no handwriting with an id went along.
 */
fun inkIdSent(io: VaultIo, main: String, taken: ShareFiles): String? {
    val sent = famdInkIds(io, taken.files[ENTRY_NOTE_FAMD] ?: return null)
    val named = if (ENTRY_NOTE_MD in taken.files && !isFanotePath(main)) inkIdsNamed(io, main) else emptyList()
    return named.firstOrNull { it in sent } ?: sent.firstOrNull()
}

/**
 * The files a link of the note at [main] takes. The one place that says so: the proof and the upload both ask it. A PDF and texts of
 * one name share `X.famd`: whose it is, 11.3 says ([famdName]). It stays out only where it is certainly another one's, as in the
 * computer and web app (`shareOwner.ts`): while it is unclear, it goes along with the text notes, which show it, and not with the PDF,
 * which does not (11.6). Throws while a file of the name cannot be read, or [FamdName.notSent]: nothing is sent then.
 * [awaited] as for [famdOwner]. A PDF that is an archive already counts too ([inkLeftToConvertedPdf]).
 *
 * [sentInk]: the ink id the link remembers of its last upload with handwriting ([inkIdSent]). When the text names it and the
 * `.famd` here is the PDF's, the link shows the note's own handwriting: nothing is sent (11.6, "A link that shows the note's own").
 */
fun shareFilesOf(io: VaultIo, main: String, awaited: Collection<String> = emptyList(), sentInk: String? = null): ShareFiles {
    val taken = filesOfLink(io, main, awaited)
    if (!taken.inkLeftOut) return taken
    val named = inkIdsNamed(io, main)
    if (sentInk != null && sentInk in named) throw java.io.IOException(SHARE_KEEPS_OWN_INK)
    return if (named.isEmpty()) taken else taken.copy(ownInkAway = true)
}

private fun filesOfLink(io: VaultIo, main: String, awaited: Collection<String>): ShareFiles {
    if (main.endsWith(FAMD_EXTENSION, ignoreCase = true)) return ShareFiles(mapOf(ENTRY_NOTE_FAMD to main))
    // An archive has its own handwriting: a loose `.famd` of its name never goes along, not even in doubt.
    if (isFanotePath(main)) return ShareFiles(mapOf(ENTRY_NOTE_MD to main), famdStays = true)
    val pdf = main.endsWith(".pdf", ignoreCase = true)
    val name = famdName(io, main, awaited, onlyAsked = true)
    // Of a damaged file the last good state stays in the link (11.6), whoever shows it; so it does while a claim contradicts the file.
    name?.notSent?.let { throw java.io.IOException(it) }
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
    // The PDF is an archive already: the same question as where 11.3 does not ask.
    if (!pdf && name.pdf == null && answer.owner == FamdSide.UNCLEAR) {
        inkLeftToConvertedPdf(io, main, famd)?.let { return ShareFiles(without, inkLeftOut = it, shared = true, famdStays = true) }
    }
    // Certainly another one's. While it is unclear, it goes along with the text notes: the PDF does not show it.
    val another = when (answer.owner) {
        FamdSide.NOTE -> pdf || !name.goesWithNote(main)
        FamdSide.PDF -> !pdf
        FamdSide.UNCLEAR -> pdf
    }
    if (!another) return ShareFiles(with(famd), shared = true)
    // Empty or cut off before its payload: beside a note such a file is damaged too, and the last good state stays (11.6).
    if (pdf && answer.owner == FamdSide.UNCLEAR) {
        val bytes = io.read(famd) ?: throw java.io.IOException("$famd cannot be read")
        if (ch.fasrv.fanotes.famd.readFamdForEdit(bytes, "", null).payload == null) throw java.io.IOException(FAMD_DAMAGED_SHARE_MESSAGE)
    }
    return ShareFiles(without, inkLeftOut = !pdf && answer.owner == FamdSide.PDF && name.holdsMarks, shared = true, famdStays = true, pdfAlone = pdf && name.holdsMarks)
}

/** Whether [taken] still holds for [main] after its files were read: the handwriting can have changed hands meanwhile, or come only then. */
fun stillTaken(io: VaultIo, main: String, taken: ShareFiles, awaited: Collection<String> = emptyList()): Boolean {
    if (taken.shared) return shareFilesOf(io, main, awaited) == taken
    if (main.endsWith(FAMD_EXTENSION, ignoreCase = true) || isFanotePath(main)) return true
    val pdf = main.endsWith(".pdf", ignoreCase = true)
    val others = if (pdf) listOf(".md", ".markdown", ch.fasrv.fanotes.fanote.FANOTE_EXTENSION) else listOf(".pdf")
    // A name the sync has listed meanwhile counts like one that is here.
    if (others.any { io.exists(companionPath(main, it)) } || onItsWay(awaited, main, others)) return false
    if (ENTRY_NOTE_FAMD !in taken.files && !taken.famdStays) return !io.exists(companionPath(main, FAMD_EXTENSION))
    // A text with a `.famd` beside a converted PDF: the archive or the file can have come, gone or changed.
    return if (!pdf && (taken.famdStays || convertedPdfNameBeside(io, main))) shareFilesOf(io, main, awaited) == taken else true
}
