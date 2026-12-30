package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.readFamdForEdit
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.json.JsonValue

/*
 * Whose `X.famd` is when a PDF and a text note have one name (FANOTE_FORMAT.md 11.3). The PDF gets the file only on
 * positive evidence; in doubt the text note keeps it. The desktop and web app have the same rule, and all of them are
 * checked against `fanotes/scripts/fixtures/famd-owner-cases.json`.
 */

enum class FamdSide { NOTE, PDF, UNCLEAR }

data class FamdOwner(
    val owner: FamdSide,
    /** The step of 11.3 that decided. */
    val step: Int,
    /** The text note that has the file: with the answer NOTE, or the one that claims the file on disk while only a transfer is pending. */
    val note: String? = null,
    /** What holds on the note's side: NOTE while only a transfer is pending and a note claims the file. */
    val noteSide: FamdSide = owner,
    /** The folder, a text note or the `.famd` could not be read. */
    val unreadable: Boolean = false,
)

/** The files of one name and the answer about them. */
internal class FamdName(
    /** The `.famd` as it stands in the folder; null: none here. */
    val famd: String?,
    /** The text notes here: `.md`, `.markdown`, typed `.fanote`, in this order. */
    val texts: List<String>,
    /** The PDF here. */
    val pdf: String?,
    /** A file of the name is on its way. */
    val awaited: Boolean,
    val pdfAwaited: Boolean,
    val answer: FamdOwner,
    /** The `.famd` holds handwriting, boxes, highlights, annotations, links or pasted pictures. */
    val holdsMarks: Boolean,
) {
    /** Converting and importing leave all files of the name as they are. */
    val waits: Boolean get() = answer.unreadable || answer.owner == FamdSide.UNCLEAR

    /** The `.famd` goes along when the text note at [path] is renamed, moved, trashed, deleted, duplicated or shared. */
    fun goesWithNote(path: String): Boolean = famd != null && when (answer.noteSide) {
        FamdSide.NOTE -> sameFile(answer.note, path)
        // Unclear: the note shows it, so it takes it. Of two text notes the first one does.
        FamdSide.UNCLEAR -> !answer.unreadable && sameFile(texts.firstOrNull(), path)
        FamdSide.PDF -> false
    }

    /** The `.famd` goes along with the PDF. */
    fun goesWithPdf(): Boolean = famd != null && !answer.unreadable && answer.owner == FamdSide.PDF

    /** The file is to be kept as a conflict copy before it is changed for the note or moved away from the PDF. */
    val copyBeforeChange: Boolean
        get() = famd != null && holdsMarks && !answer.unreadable && answer.noteSide == FamdSide.UNCLEAR && (pdf != null || pdfAwaited)

    /** As [copyBeforeChange], for a rename or move of the PDF, which leaves the file where it is. */
    val copyBeforePdfLeaves: Boolean
        get() = famd != null && holdsMarks && !answer.unreadable && answer.owner == FamdSide.UNCLEAR && (pdf != null || pdfAwaited)
}

/** Two files of one ending among [files] of one name: the storage keeps two notes apart that only capitals tell apart. */
internal fun holdsTwoOfAKind(files: List<String>) = files.groupBy { extensionOf(it) }.any { it.value.size > 1 }

private fun sameFile(one: String?, other: String): Boolean = one != null && nameKey(one) == nameKey(other)

/** The name of a note file without its ending, as [nameKey] compares it. */
private fun stemKey(path: String): String = nameKey(path).substringBeforeLast('.')

private val TEXT_ENDINGS = listOf(".md", ".markdown", FANOTE_EXTENSION)
private val NAME_ENDINGS = TEXT_ENDINGS + ".pdf" + FAMD_EXTENSION

private fun parentOf(path: String) = path.trim('/').substringBeforeLast('/', "")

private val HIDDEN_COMMENT = Regex("""<!--\s*fanotes-[\s\S]*?-->""")
private val INK_LINES = Regex("""<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->""")
private const val PDF_MARKS_COMMENT = "<!-- fanotes-pdf-marks-"

private fun plain(text: String) = text.replace("\r\n", "\n").trim { it.isWhitespace() || it == '\uFEFF' }
private fun typedText(text: String) = plain(text.replace(HIDDEN_COMMENT, ""))
internal fun inkLines(text: String) = INK_LINES.findAll(text).map { it.groupValues[1] }.toList()

/** What the rule needs of a `.famd`. */
private class FamdFacts(val text: String, val ids: List<String>, val pdfFrame: Boolean, val pdfLayout: Boolean, val marks: Boolean)

private class Unreadable(path: String, cause: Throwable? = null) : java.io.IOException("$path cannot be read", cause)

private fun <T> readable(path: String, read: () -> T?): T = try {
    read() ?: throw Unreadable(path)
} catch (error: Unreadable) {
    throw error
} catch (error: Exception) {
    throw Unreadable(path, error)
} catch (error: OutOfMemoryError) {
    throw Unreadable(path, error)
}

private fun famdFacts(io: VaultIo, path: String): FamdFacts = readable(path) {
    val bytes = io.read(path) ?: return@readable null
    val famd = readFamdForEdit(bytes, "", null)
    val payload = famd.payload
    // A file that names a payload nobody can read holds what cannot be known.
    if (payload == null && famdHeaderStored(bytes)) return@readable null
    val text = stripFamdPayload(bytes.decodeToString())
    val ink = payload?.obj("ink")
    fun filled(key: String) = payload?.array(key)?.items?.isNotEmpty() == true
    val annotations = payload?.array("annotations")?.items.orEmpty().any { item ->
        val entry = item as? JsonValue.Obj ?: return@any false
        entry.string("kind") != "terms" || (entry.array("list")?.items?.size ?: 0) > 0
    }
    FamdFacts(
        text = text,
        ids = inkLines(text) + listOfNotNull(ink?.string("id")),
        pdfFrame = ch.fasrv.fanotes.ink.pdfFrameMarker(payload) != null,
        pdfLayout = ink?.get("pdfLayout") is JsonValue.Obj,
        marks = documentHasMarks(famd.document) || filled("textFields") || filled("noteLinks") || annotations || PDF_MARKS_COMMENT in text ||
            ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown(text).isNotEmpty(),
    )
}

private fun textOfNote(io: VaultIo, path: String): String = readable(path) {
    if (extensionOf(path) == FANOTE_EXTENSION) openVaultFanote(io, path)?.use { it.read(ENTRY_NOTE_MD).decodeToString() }
    else io.readHead(path, 32 * 1024 * 1024)?.bytes?.decodeToString()?.let { if ("fanotes-famd" in it) stripFamdPayload(it) else it }
}

/** A `.fanote` that holds a text note; a PDF or page archive is none. One nobody can open counts: it may be. */
private fun isTypedArchive(io: VaultIo, path: String): Boolean =
    runCatching { openVaultFanote(io, path)?.use { it.kind == null || it.kind == FanoteKind.MARKDOWN } }.getOrNull() ?: true

/**
 * The files of the name of [path] (any file of the name, existing or not) and whose its `.famd` is. [awaited] are vault
 * paths that are on their way (a download that waits); a write that was cut off counts too. With [onlyAsked], null where
 * 11.3 does not ask: no text note has the name of a PDF or of a `.famd` made on a PDF. Then nothing is read but, for a
 * text note with a `.famd` and no PDF, that file (only it says whether it was made on one). A page layout says so too where
 * [layoutAsks]; a share asks as the computer and the web app do, by the `pdfFrame` alone.
 */
internal fun famdName(io: VaultIo, path: String, awaited: Collection<String> = emptyList(), onlyAsked: Boolean = false, layoutAsks: Boolean = false): FamdName? {
    val normalized = path.trim('/')
    val folder = parentOf(normalized)
    val key = stemKey(normalized)
    fun ofName(file: String) = parentOf(file).equals(folder, ignoreCase = true) && extensionOf(file) in NAME_ENDINGS && stemKey(file) == key
    val listed = try {
        io.list(folder).filter { !it.directory }.map { it.path.trim('/') }
    } catch (error: Exception) {
        // Without the listing a text note is looked for by its name. Where none is, 11.3 does not ask: a PDF on its own
        // must not leave its handwriting behind because one look failed.
        if (onlyAsked) {
            val stem = normalized.substringBeforeLast('.')
            if (awaited.none { stemKey(it) == key && extensionOf(it) in TEXT_ENDINGS } && TEXT_ENDINGS.none { io.exists(stem + it) }) return null
        }
        return FamdName(null, emptyList(), null, false, false, FamdOwner(FamdSide.UNCLEAR, 1, unreadable = true), false)
    }
    var members = listed.filter(::ofName)
    // Where the storage tells `Skript` from `skript` and holds two of a kind, each keeps its own files.
    if (holdsTwoOfAKind(members)) {
        members = members.filter { it.substringBeforeLast('.') == normalized.substringBeforeLast('.') }.ifEmpty { members }
    }
    fun here(extension: String) = members.filter { extensionOf(it) == extension }.let { found ->
        found.firstOrNull { it.substringBeforeLast('.') == normalized.substringBeforeLast('.') } ?: found.firstOrNull()
    }
    val coming = (awaited.map { it.trim('/') } + members.filter(io::hasUnfinishedWrite)).filter(::ofName)
    val famd = here(FAMD_EXTENSION)
    val pdf = here(".pdf")
    val pdfAwaited = coming.any { extensionOf(it) == ".pdf" }
    val named = TEXT_ENDINGS.mapNotNull(::here)
    if (onlyAsked) {
        if (named.isEmpty() && coming.none { extensionOf(it) in TEXT_ENDINGS }) return null
        if (pdf == null && !pdfAwaited) {
            if (famd == null || named.none { extensionOf(it) != FANOTE_EXTENSION }) return null
            val made = runCatching { famdFacts(io, famd).let { it.pdfFrame || layoutAsks && it.pdfLayout } }.getOrDefault(false)
            if (!made) return null
        }
    }
    val texts = named.filter { extensionOf(it) != FANOTE_EXTENSION || isTypedArchive(io, it) }
    if (onlyAsked && texts.isEmpty() && coming.none { extensionOf(it) in TEXT_ENDINGS }) return null

    var marks = false
    fun result(answer: FamdOwner) = FamdName(famd, texts, pdf, coming.isNotEmpty(), pdfAwaited, answer, marks)
    val facts: FamdFacts?
    val typed: List<String>
    var claim: String? = null
    try {
        facts = famd?.let { famdFacts(io, it) }
        marks = facts?.marks == true
        // Without a .famd nothing is claimed and no text decides.
        val bodies = if (facts == null) emptyList() else texts.map { it to textOfNote(io, it) }
        typed = bodies.map { typedText(it.second) }
        if (facts != null) {
            claim = bodies.firstOrNull { plain(it.second).isNotEmpty() && plain(it.second) == plain(facts.text) }?.first
                ?: bodies.firstOrNull { (_, text) -> inkLines(text).any { it in facts.ids } }?.first
        }
    } catch (_: Unreadable) {
        // What cannot be read may hold marks.
        marks = famd != null
        return result(FamdOwner(FamdSide.UNCLEAR, 1, unreadable = true))
    }
    fun note(step: Int, file: String) = result(FamdOwner(FamdSide.NOTE, step, file))
    fun pdfGets(step: Int) = result(FamdOwner(FamdSide.PDF, step))
    fun unclear(step: Int) = result(FamdOwner(FamdSide.UNCLEAR, step))
    if (coming.isNotEmpty()) {
        return if (claim == null) unclear(1) else result(FamdOwner(FamdSide.UNCLEAR, 1, claim, noteSide = FamdSide.NOTE))
    }
    if (facts == null) return if (texts.isEmpty()) pdfGets(2) else note(2, texts.first())
    claim?.let { return note(3, it) }
    // Without a text note and without a PDF the .famd is a note of its own.
    if (texts.isEmpty()) return if (pdf == null) note(4, famd!!) else pdfGets(4)
    if (facts.pdfFrame && (typedText(facts.text).isEmpty() || pdf == null)) return pdfGets(5)
    // Made on a PDF that is not here yet, and nobody announced it: the same answers as with the PDF, never the note's.
    if (pdf == null && !facts.pdfLayout) return note(6, texts.first())
    if (typedText(facts.text).isNotEmpty()) return unclear(7)
    if (typed.any { it.isEmpty() }) return unclear(8)
    if (facts.pdfLayout) return pdfGets(9)
    return unclear(10)
}

/** [text] without the lines that name a drawing, but for those in [keep]. As it is when there is none to take out. */
internal fun withoutInkLines(text: String, keep: Collection<String>): String =
    if (inkLines(text).all { it in keep }) text else INK_LINES.replace(text) { if (it.groupValues[1] in keep) it.value else "" }.trimEnd()

/** The bytes [famd] name the drawing the text [note] names: the claim of 11.3 step 3, without a look at any other file. */
internal fun plainlyClaimedBy(note: ByteArray?, famd: ByteArray): Boolean {
    val id = inkLines(note?.decodeToString() ?: return false).firstOrNull() ?: return false
    val line = "fanotes-ink:$id".encodeToByteArray()
    val at = (0..famd.size - line.size).firstOrNull { from -> line.indices.all { famd[from + it] == line[it] } } ?: return false
    val next = famd.getOrNull(at + line.size)?.toInt()?.toChar() ?: return false
    return !next.isLetterOrDigit() && next != '_' && next != '-'
}

/** Whose `.famd` of the name of [path] is (11.3). */
fun famdOwner(io: VaultIo, path: String, awaited: Collection<String> = emptyList()): FamdOwner =
    famdName(io, path, awaited)!!.answer

/**
 * True when a text note has the name of the PDF at [pdf]: `X.md`, `X.markdown` or any `X.fanote` in its folder (NFC,
 * capitals ignored). The PDF's own archive is none. Only the folder is listed; throws when it cannot be.
 */
internal fun textNoteBeside(io: VaultIo, pdf: String): Boolean {
    val path = pdf.trim('/')
    val key = stemKey(path)
    return io.list(parentOf(path)).any {
        !it.directory && it.path.trim('/') != path && extensionOf(it.path) in TEXT_ENDINGS && stemKey(it.path.trim('/')) == key
    }
}

/** What a conversion adds to the name of the PDF of `X.md`: nothing, ` (PDF)`, ` (PDF 2)` or ` (2)`, as [stemKey] compares. */
private val CONVERTED_LABEL = Regex("""(?: \((?:pdf(?: [0-9]+)?|[0-9]+)\))?""")

private fun filesBeside(io: VaultIo, note: String): List<String> {
    val folder = parentOf(note)
    return io.list(folder).filter { !it.directory }.map { it.path.trim('/') }.filter { parentOf(it).equals(folder, ignoreCase = true) }
}

/** The `.fanote` among [files] with a name a conversion gives the PDF of [note]'s name, in the order the computer app asks them. */
private fun convertedNames(files: List<String>, note: String): List<String> {
    val key = stemKey(note)
    return files.filter { file ->
        val stem = stemKey(file)
        extensionOf(file) == FANOTE_EXTENSION && stem.startsWith(key) && CONVERTED_LABEL.matches(stem.substring(key.length))
    }.sortedBy { it.substringAfterLast('/') }
}

/** An archive beside [note] can be the converted PDF of its name. Only the folder is listed; throws when it cannot be. */
internal fun convertedPdfNameBeside(io: VaultIo, note: String): Boolean = convertedNames(filesBeside(io, note), note).isNotEmpty()

/**
 * The `.famd` at [famd] beside the loose text note [note], whose PDF may be an archive already, so that no loose PDF raises the
 * question (11.3, "Handwriting beside a converted PDF", rule 1; `ofConvertedPdf` in the computer app). Null: it goes along as ever.
 * Else it stays with the PDF: true when it is the PDF's, false when the typed `X.fanote` of the name claims it. Throws while a text
 * or an archive that would tell cannot be read. No archive is opened unless the file holds marks, has no typed text and no loose
 * text claims it.
 */
internal fun inkLeftToConvertedPdf(io: VaultIo, note: String, famd: String): Boolean? {
    val path = note.trim('/')
    val files = filesBeside(io, path)
    val archives = convertedNames(files, path)
    if (archives.isEmpty()) return null
    // A `.famd` that cannot be read or is damaged is as ever: the reader of the note says so.
    val facts = try { famdFacts(io, famd) } catch (_: Unreadable) { return null }
    // A line that names a drawing is a mark too: the web app keeps the strokes beside the file.
    if (!facts.marks && inkLines(facts.text).isEmpty() || typedText(facts.text).isNotEmpty()) return null
    fun claims(text: String) = plain(text).isNotEmpty() && plain(text) == plain(facts.text) || inkLines(text).any { it in facts.ids }
    val key = stemKey(path)
    val loose = files.filter { extensionOf(it) != FANOTE_EXTENSION && extensionOf(it) in TEXT_ENDINGS && stemKey(it) == key }
    if ((listOf(path) + loose).distinct().any { claims(textOfNote(io, it)) }) return null
    fun kind(archive: String) = readable(archive) { openVaultFanote(io, archive)?.use { it.kind?.id.orEmpty() } }
    // The first PDF settles it; one before it that cannot be read may be the PDF.
    if (archives.none { kind(it) == FanoteKind.PDF.id }) return null
    // The name's own `X.fanote` can be a note that claims the file: then it is that one's, not the PDF's.
    return archives.filter { stemKey(it) == key }.none { kind(it) == FanoteKind.MARKDOWN.id && claims(textOfNote(io, it)) }
}

/**
 * Keeps [famd] byte for byte as `X (Konflikt <hash>).famd` and returns that path; throws when it cannot be kept, and the
 * change it was for is not made then. The name comes from the bytes, so two devices make one file. A file with other
 * bytes is never written over.
 */
internal fun keepFamdCopy(io: VaultIo, famd: String): String {
    val failed = "Von der Handschrift konnte keine Kopie angelegt werden. Nichts wurde geändert."
    val bytes = io.read(famd) ?: throw java.io.IOException(failed)
    val sha = streamSha256(bytes.inputStream()).first
    val stem = famd.substringBeforeLast('.')
    for (hash in listOf(sha.take(8), sha)) {
        val copy = "$stem (Konflikt $hash)$FAMD_EXTENSION"
        if (io.exists(copy)) {
            if (io.read(copy)?.contentEquals(bytes) == true) return copy
            continue
        }
        io.writeVerified(copy, { bytes.inputStream() }, bytes.size.toLong(), sha)
        if (io.read(copy)?.contentEquals(bytes) != true) throw java.io.IOException(failed)
        return copy
    }
    throw java.io.IOException(failed)
}
