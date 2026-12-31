package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.famd.newerPayloadIndex
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.readFamdForEdit
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson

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
    /** The `.famd` holds handwriting, boxes, highlights, annotations, links or pasted pictures. A damaged one counts as holding them. */
    val holdsMarks: Boolean,
    /** The `.famd` was read and names a payload that cannot be understood: nobody writes into it, and it is not sent. */
    val damaged: Boolean = false,
    /** The text note that claims the `.famd`, whatever the answer is. */
    val claim: String? = null,
    /** A note claims the `.famd`, and it says as well that it was made on the PDF, which is here or on its way (step 3). */
    val contradicts: Boolean = false,
    /** The `.famd` is of a format this version does not know: nobody writes it anew, converts or sends it. */
    val newer: Boolean = false,
    /** The `.famd` says it was made on a PDF: one can still come, also while none is here or announced. */
    val madeOnPdf: Boolean = false,
    /** Typed words in its own text part. */
    val holdsWords: Boolean = false,
) {
    /** Something of a person, of which a copy is kept first: words count too, they can be somebody's only ones. */
    val worthACopy: Boolean get() = holdsMarks || holdsWords

    /** Converting and importing leave all files of the name as they are. */
    val waits: Boolean get() = newer || answer.unreadable || answer.owner == FamdSide.UNCLEAR

    /**
     * The `.famd` goes along when the text note at [path] is renamed, moved, trashed, deleted, duplicated or shared. A
     * typed archive takes only what the answer gives it: an unclear or damaged file is not the typed note's (11.6).
     */
    fun goesWithNote(path: String): Boolean = famd != null && when (answer.noteSide) {
        FamdSide.NOTE -> sameFile(answer.note, path)
        // Unclear: the note shows it, so it takes it. Of two text notes the one that claims it does, else the first one.
        FamdSide.UNCLEAR -> !answer.unreadable && extensionOf(path) != FANOTE_EXTENSION && sameFile(claim ?: texts.firstOrNull(), path)
        FamdSide.PDF -> false
    }

    /** The `.famd` goes along with the PDF. */
    fun goesWithPdf(): Boolean = famd != null && !answer.unreadable && answer.owner == FamdSide.PDF

    /** Why neither the note nor the PDF is shared; null: nothing speaks against it. */
    val notSent: String?
        get() = when {
            famd == null || answer.unreadable -> null
            newer -> FAMD_NEWER_SHARE_MESSAGE
            answer.owner != FamdSide.UNCLEAR -> null
            damaged -> FAMD_DAMAGED_SHARE_MESSAGE
            contradicts -> FAMD_CONTRADICTS_SHARE_MESSAGE
            else -> null
        }

    /** The file is to be kept as a conflict copy before it is changed for the note or moved away from the PDF. */
    val copyBeforeChange: Boolean
        get() = famd != null && worthACopy && !answer.unreadable && answer.noteSide == FamdSide.UNCLEAR && (pdf != null || pdfAwaited || contradicts || madeOnPdf)

    /** As [copyBeforeChange], for a rename or move of the PDF, which leaves the file where it is. */
    val copyBeforePdfLeaves: Boolean
        get() = famd != null && worthACopy && !answer.unreadable && answer.owner == FamdSide.UNCLEAR && (pdf != null || pdfAwaited)
}

/**
 * Why a PDF shows no handwriting and takes none: a text note has its name, and the `.famd` is that one's or nobody can say whose
 * (FANOTE_FORMAT.md 11.6). [sentence] is a German catalog key, the same as in the computer app.
 */
enum class PdfInkHeld(val sentence: String) {
    /** The `.famd` holds marks, or could not be read: some of them may be the PDF's. */
    MAYBE_HIDDEN("Es gibt auch eine Notiz mit diesem Namen. Darum lässt sich auf diesem PDF nicht schreiben. Das PDF hat vielleicht Handschrift, die hier nicht angezeigt wird; sie liegt bei der Notiz."),
    NAME_TAKEN("Es gibt auch eine Notiz mit diesem Namen. Darum lässt sich auf diesem PDF nicht schreiben."),
    /** By the files that are here it is the PDF's, but one of them is on its way: the page waits as it does for late handwriting. */
    ARRIVING(INK_PENDING_MESSAGE),
}

/** What the PDF of this name says instead of its handwriting; null: the `.famd` is its own. */
internal fun FamdName.heldFromPdf(): PdfInkHeld? = when {
    answer.owner == FamdSide.PDF -> null
    answer.unreadable || holdsMarks -> PdfInkHeld.MAYBE_HIDDEN
    else -> PdfInkHeld.NAME_TAKEN
}

/**
 * Whether the loose PDF at [path] shows its `.famd` and takes strokes (null), or why not. Without a text note of its name only the
 * folder is listed. [awaited] as for [famdOwner]; a page that is open already asks without it, by the files that are here.
 */
fun pdfInkHeld(io: VaultIo, path: String, awaited: Collection<String> = emptyList()): PdfInkHeld? {
    val name = famdName(io, path, awaited, onlyAsked = true) ?: return null
    val held = name.heldFromPdf()
    // The sentence would come and go with every sync that brings a new text of the note.
    return if (held != null && name.awaited && awaited.isNotEmpty() && pdfInkHeld(io, path) == null) PdfInkHeld.ARRIVING else held
}

/**
 * One lock for all files of a name: "whose is the `.famd`" and the write that follows are one step for the sync too, which puts
 * arriving files in place under it ([ifFileUnchanged]). Taken last, after the planner's lock and that of an archive; whoever has it
 * waits for no other one.
 */
internal object NameLocks {
    private val locks = java.util.concurrent.ConcurrentHashMap<String, Any>()

    fun <T> holding(path: String, action: () -> T): T =
        synchronized(locks.computeIfAbsent(parentOf(path).lowercase() + "/" + stemKey(path)) { Any() }, action)
}

/** The PDFs among [paths] with a text note or typed archive of their name beside them: only those can lose or get back their handwriting. */
fun pdfsBesideNotes(paths: Collection<String>): Set<String> {
    val texts = paths.filter { extensionOf(it) in TEXT_ENDINGS }.mapTo(HashSet()) { parentOf(it).lowercase() to stemKey(it) }
    return if (texts.isEmpty()) emptySet() else paths.filterTo(HashSet()) { extensionOf(it) == ".pdf" && (parentOf(it).lowercase() to stemKey(it)) in texts }
}

/** A file of the name of [path] with one of [endings] is on its way. */
internal fun onItsWay(awaited: Collection<String>, path: String, endings: List<String>): Boolean =
    awaited.any { extensionOf(it) in endings && parentOf(it).equals(parentOf(path), ignoreCase = true) && stemKey(it) == stemKey(path) }

/** Two files of one ending among [files] of one name: the storage keeps two notes apart that only capitals tell apart. */
internal fun holdsTwoOfAKind(files: List<String>) = files.groupBy { extensionOf(it) }.any { it.value.size > 1 }

private fun sameFile(one: String?, other: String): Boolean = one != null && nameKey(one) == nameKey(other)

/** The name of a note file without its ending, as [nameKey] compares it. */
private fun stemKey(path: String): String = nameKey(path).substringBeforeLast('.')

private val TEXT_ENDINGS = listOf(".md", ".markdown", FANOTE_EXTENSION)
private val NAME_ENDINGS = TEXT_ENDINGS + ".pdf" + FAMD_EXTENSION

private fun parentOf(path: String) = path.trim('/').substringBeforeLast('/', "")

private val NEWER_SCHEMA = Regex("""fanotes-famd-v(\d+)""")
private val HIDDEN_COMMENT = Regex("""<!--\s*fanotes-[\s\S]*?-->""")
private val INK_LINES = Regex("""<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->""")
private const val PDF_MARKS_COMMENT = "<!-- fanotes-pdf-marks-"

private fun plain(text: String) = text.replace("\r\n", "\n").trim { it.isWhitespace() || it == '\uFEFF' }
internal fun typedText(text: String) = plain(text.replace(HIDDEN_COMMENT, ""))
internal fun inkLines(text: String) = INK_LINES.findAll(text).map { it.groupValues[1] }.toList()

/** What the rule needs of a `.famd`. */
private class FamdFacts(
    val text: String, val ids: List<String>, val pdfFrame: Boolean, val pdfLayout: Boolean, val marks: Boolean,
    val damaged: Boolean = false, val newer: Boolean = false,
)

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

/** A payload that a newer app version wrote whole: not understood here, and not damaged. */
private fun isNewerPayload(source: String): Boolean {
    val header = maxOf(source.lastIndexOf("fanotes-famd:v1"), source.lastIndexOf("fanotes-famd:v2"))
    val start = if (header < 0) -1 else source.indexOf("\n{", header)
    if (start < 0) return false
    val schema = runCatching { (parseJson(source.substring(start)) as? JsonValue.Obj)?.string("schema") }.getOrNull() ?: return false
    return (NEWER_SCHEMA.matchEntire(schema)?.groupValues?.get(1)?.toIntOrNull() ?: 0) > 2
}

/**
 * The facts of the `.famd` at [path]. A file that is not handed over cannot be read (the operations on it are refused);
 * one that is read and then makes no sense is damaged, which must not leave a note that can never be renamed or deleted.
 */
private fun famdFacts(io: VaultIo, path: String): FamdFacts {
    val bytes = readable(path) { io.read(path) }
    return readable(path) { factsOf(bytes) }
}

private fun factsOf(bytes: ByteArray): FamdFacts {
    val source = bytes.decodeToString()
    val later = newerPayloadIndex(source)
    val text = if (later >= 0) source.substring(0, later).trimEnd() else stripFamdPayload(source)
    fun damaged() = FamdFacts(text, inkLines(text), pdfFrame = false, pdfLayout = false, marks = true, damaged = true)
    fun newer() = FamdFacts(text, inkLines(text), pdfFrame = false, pdfLayout = false, marks = true, newer = true)
    if (later >= 0) return newer()
    // Zeros are what a power cut leaves of a file.
    if (source.indexOf('\u0000') >= 0) return damaged()
    val parsed = try {
        readFamdForEdit(bytes, "", null)
    } catch (error: JsonLimitException) {
        // Too large to be looked at here: not known to be damaged.
        throw error
    } catch (_: Exception) {
        null
    }
    val payload = parsed?.payload
    if (payload == null && famdHeaderStored(bytes)) {
        // A newer format is judged by its text alone, as the desktop does.
        return if (isNewerPayload(source)) newer() else damaged()
    }
    val ink = payload?.obj("ink")
    fun filled(key: String) = payload?.array(key)?.items?.isNotEmpty() == true
    val annotations = payload?.array("annotations")?.items.orEmpty().any { item ->
        val entry = item as? JsonValue.Obj ?: return@any false
        entry.string("kind") != "terms" || (entry.array("list")?.items?.size ?: 0) > 0
    }
    return FamdFacts(
        text = text,
        ids = inkLines(text) + listOfNotNull(ink?.string("id")),
        pdfFrame = ch.fasrv.fanotes.ink.pdfFrameMarker(payload) != null,
        pdfLayout = ink?.get("pdfLayout") is JsonValue.Obj,
        marks = parsed != null && documentHasMarks(parsed.document) || filled("textFields") || filled("noteLinks") || annotations || PDF_MARKS_COMMENT in text ||
            // The web app writes no more than this line into the file of a PDF: the strokes are in the record it names.
            inkLines(text).isNotEmpty() ||
            ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown(text).isNotEmpty(),
    )
}

/** The app's own lines, without the way they are spaced. */
private fun appLines(text: String) = HIDDEN_COMMENT.findAll(text).map { it.value.filterNot(Char::isWhitespace) }.toList()

/** What somebody set on the pages, beside the strokes. */
private val MARK_LISTS = listOf("textFields", "annotations", "noteLinks")

/** The items of a list as they are compared. Where a link starts is the file it is in: the app writes that anew after a rename. */
private fun markKeys(list: String, items: JsonValue?): List<String> = (items as? JsonValue.Arr)?.items.orEmpty().map { item ->
    "$list:" + ch.fasrv.fanotes.sync.stable(if (list == "noteLinks" && item is JsonValue.Obj) JsonValue.Obj(LinkedHashMap(item.fields - "sourcePath")) else item)
}

/**
 * Whether [there] has all that makes up the marks of [mine], and its typed text: only then may it take the place of [mine] without a
 * copy. The same as `famdHolds` in the desktop's famdOwner.mjs. In doubt it does not: strokes under a folded section are not looked
 * for one by one, and in a damaged or newer file nobody can look.
 */
internal fun famdHolds(there: ByteArray, mine: ByteArray): Boolean = try {
    if (there.contentEquals(mine)) true
    else {
        val other = factsOf(there)
        val own = factsOf(mine)
        val payload = ch.fasrv.fanotes.famd.parseFamd(mine.decodeToString()).payload
        val ink = payload?.obj("ink")
        val folded = ink != null && ch.fasrv.fanotes.famd.inkHasMarks(JsonValue.Obj(LinkedHashMap(ink.fields - "strokes")))
        if (other.damaged || other.newer || own.damaged || own.newer || folded) false
        else {
            val theirs = ch.fasrv.fanotes.famd.parseFamd(there.decodeToString()).payload
            fun marks(of: JsonValue.Obj?) = markKeys("strokes", of?.obj("ink")?.get("strokes")) + MARK_LISTS.flatMap { markKeys(it, of?.get(it)) }
            val known = (marks(theirs) + appLines(other.text)).toSet()
            // A drawing that is in this very file was compared stroke by stroke. Of any other, the line is all there is of it here.
            val drawings = other.ids + listOfNotNull(ink?.string("id")?.takeIf { ink.array("strokes")?.items?.isNotEmpty() == true })
            marks(payload).all { it in known } &&
                inkLines(own.text).all { it in drawings } &&
                appLines(own.text).all { it.startsWith("<!--fanotes-ink:") || it in known } &&
                typedText(own.text) in typedText(other.text)
        }
    }
} catch (_: Exception) {
    false
}

/** Marks or typed words, or nobody can tell: what a person may miss when the `.famd` [bytes] is gone. */
internal fun famdHoldsSomething(bytes: ByteArray): Boolean = try {
    // A line that names a drawing counts too, as on the computer: the strokes can be beside the file.
    factsOf(bytes).let { it.marks || inkLines(it.text).isNotEmpty() || typedText(it.text).isNotEmpty() }
} catch (_: Exception) {
    true
}

private fun textOfNote(io: VaultIo, path: String): String = readable(path) {
    if (extensionOf(path) == FANOTE_EXTENSION) openVaultFanote(io, path)?.use { it.read(ENTRY_NOTE_MD).decodeToString() }
    else io.readHead(path, 32 * 1024 * 1024)?.bytes?.decodeToString()?.let { if ("fanotes-famd" in it) stripFamdPayload(it) else it }
}

/** The drawings the text note at [note] names by its ink lines; throws when it cannot be read. */
internal fun inkIdsNamed(io: VaultIo, note: String): List<String> = inkLines(textOfNote(io, note))

/** The ids of the drawing in the `.famd` at [famd]; throws when it cannot be read. */
internal fun famdInkIds(io: VaultIo, famd: String): List<String> = famdFacts(io, famd).ids

/** A `.fanote` that holds a text note; a PDF or page archive is none. One nobody can open counts: it may be. */
private fun isTypedArchive(io: VaultIo, path: String): Boolean =
    runCatching { openVaultFanote(io, path)?.use { it.kind == null || it.kind == FanoteKind.MARKDOWN } }.getOrNull() ?: true

/**
 * The files of the name of [path] (any file of the name, existing or not) and whose its `.famd` is. [awaited] are vault
 * paths that are on their way (a download that waits); a write that was cut off counts too. With [onlyAsked], null where
 * 11.3 does not ask: no text note has the name of a PDF or of a `.famd` made on a PDF. Then nothing is read but, for a
 * text note with a `.famd` and no PDF, that file (only it says whether it was made on one, by its frame or its page layout).
 */
internal fun famdName(io: VaultIo, path: String, awaited: Collection<String> = emptyList(), onlyAsked: Boolean = false): FamdName? {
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
            val asks = runCatching { famdFacts(io, famd).let { it.pdfFrame || it.pdfLayout || it.damaged || it.newer } }.getOrDefault(false)
            if (!asks) return null
        }
    }
    val texts = named.filter { extensionOf(it) != FANOTE_EXTENSION || isTypedArchive(io, it) }
    if (onlyAsked && texts.isEmpty() && coming.none { extensionOf(it) in TEXT_ENDINGS }) return null

    var marks = false
    var words = false
    var damaged = false
    var contradicts = false
    var newer = false
    var made = false
    var claim: String? = null
    fun result(answer: FamdOwner) = FamdName(famd, texts, pdf, coming.isNotEmpty(), pdfAwaited, answer, marks, damaged, claim, contradicts, newer, made, words)
    val facts: FamdFacts?
    val typed: List<String>
    try {
        facts = famd?.let { famdFacts(io, it) }
        marks = facts?.marks == true
        words = facts != null && typedText(facts.text).isNotEmpty()
        damaged = facts?.damaged == true
        newer = facts?.newer == true
        made = facts != null && (facts.pdfFrame || facts.pdfLayout)
        // Without a .famd nothing is claimed and no text decides.
        val bodies = if (facts == null) emptyList() else texts.map { it to textOfNote(io, it) }
        typed = bodies.map { typedText(it.second) }
        // A damaged file is nobody's by its text: that would let somebody write into it.
        if (facts != null && !facts.damaged) {
            claim = bodies.firstOrNull { plain(it.second).isNotEmpty() && plain(it.second) == plain(facts.text) }?.first
                ?: bodies.firstOrNull { (_, text) -> inkLines(text).any { it in facts.ids } }?.first
        }
        // Without a PDF, here or to come, the claim is enough: a note that was brought back alone must not wait for ever.
        // A newer format may say it was made on the PDF in a way that is not read here.
        contradicts = claim != null && (pdf != null || coming.isNotEmpty()) && (made || newer)
    } catch (_: Unreadable) {
        // What cannot be read may hold marks.
        marks = famd != null
        return result(FamdOwner(FamdSide.UNCLEAR, 1, unreadable = true))
    }
    fun note(step: Int, file: String) = result(FamdOwner(FamdSide.NOTE, step, file))
    fun pdfGets(step: Int) = result(FamdOwner(FamdSide.PDF, step))
    fun unclear(step: Int) = result(FamdOwner(FamdSide.UNCLEAR, step))
    if (coming.isNotEmpty()) {
        return if (claim == null || contradicts) unclear(1) else result(FamdOwner(FamdSide.UNCLEAR, 1, claim, noteSide = FamdSide.NOTE))
    }
    if (facts == null) return if (texts.isEmpty()) pdfGets(2) else note(2, texts.first())
    if (facts.damaged && texts.isNotEmpty()) return unclear(2)
    if (contradicts) return unclear(3)
    claim?.let { return note(3, it) }
    // Without a text note and without a PDF the .famd is a note of its own.
    if (texts.isEmpty()) return if (pdf == null) note(4, famd!!) else pdfGets(4)
    if (facts.pdfFrame && (typedText(facts.text).isEmpty() || pdf == null)) return pdfGets(5)
    // A layout says the same as a pdfFrame: the PDF has not arrived, and nothing told of it yet.
    if (pdf == null && !facts.pdfLayout) return note(6, texts.first())
    if (typedText(facts.text).isNotEmpty()) return unclear(7)
    if (typed.any { it.isEmpty() }) return unclear(8)
    if (facts.pdfLayout) return pdfGets(9)
    return unclear(10)
}

private val PDF_RECORDS = listOf("\"pdfFrame\"", "\"pdfLayout\"").map { it.encodeToByteArray() }

/** Where [token] starts in [bytes], or -1. */
private fun indexOf(bytes: ByteArray, token: ByteArray): Int {
    for (at in 0..bytes.size - token.size) {
        if (bytes[at] == token[0] && (1 until token.size).all { bytes[at + it] == token[it] }) return at
    }
    return -1
}

/**
 * The bytes [famd] name the drawing the text [note] names, and hold nothing that says they were made on a PDF: the claim of
 * 11.3 step 3, without a look at any other file. False: ask [famdName].
 */
internal fun plainlyClaimedBy(note: ByteArray?, famd: ByteArray): Boolean {
    val id = inkLines(note?.decodeToString() ?: return false).firstOrNull() ?: return false
    val line = "fanotes-ink:$id".encodeToByteArray()
    val at = indexOf(famd, line)
    if (at < 0) return false
    val next = famd.getOrNull(at + line.size)?.toInt()?.toChar() ?: return false
    return !next.isLetterOrDigit() && next != '_' && next != '-' && PDF_RECORDS.all { indexOf(famd, it) < 0 }
}

/** A conflict copy [keepFamdCopy] made of the `.famd` at [famd] lies beside it, also when it was converted since. Throws when the folder cannot be listed. */
internal fun hasKeptFamdCopy(io: VaultIo, famd: String): Boolean {
    val stem = stemKey(famd)
    return io.list(parentOf(famd)).any { !it.directory && KEPT_COPY.matches(nameKey(it.path.trim('/')).removePrefix(stem)) && nameKey(it.path.trim('/')).startsWith(stem) }
}

/** Said after a rename, move or trash that kept a copy first; `{1}` is its name (German catalog key). */
const val KEPT_COPY_NOTICE = "Eine Kopie der Handschrift liegt in „{1}“."

private val KEPT_COPY = Regex(""" \(konflikt [0-9a-f]{8,64}\)\.(?:famd|fanote)""")

/** [text] without the lines that name a drawing, but for those in [keep]. As it is when there is none to take out. */
internal fun withoutInkLines(text: String, keep: Collection<String>): String =
    if (inkLines(text).all { it in keep }) text else INK_LINES.replace(text) { if (it.groupValues[1] in keep) it.value else "" }.trimEnd()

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
    // A `.famd` that cannot be read, is damaged or of a newer version is as ever: the reader of the note says so.
    val facts = try { famdFacts(io, famd) } catch (_: Unreadable) { return null }
    if (facts.damaged || facts.newer) return null
    if (!facts.marks || typedText(facts.text).isNotEmpty()) return null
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
    val failed = FAMD_COPY_MESSAGE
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
