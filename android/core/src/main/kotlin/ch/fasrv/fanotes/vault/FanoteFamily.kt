package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.fanote.ByteArrayFanoteSource
import ch.fasrv.fanotes.fanote.DIR_ASSETS
import ch.fasrv.fanotes.fanote.DIR_PICTURES
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanoteSource
import ch.fasrv.fanotes.fanote.entryNameProblem
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/*
 * The fixed mapping between a legacy note family (Name.md / Name.famd / Name.pdf, side pages, worksheets, ink assets)
 * and the entries of a .fanote archive (FANOTE_FORMAT.md section 3). Conversion, the working copy (which is a tiny
 * legacy vault holding one family) and "convert back" all use it, so every direction maps the same files byte for byte.
 */

const val FANOTE_ALIASES_PATH = ".fanotes/fanote-aliases.json"
/** Where a list of old names that could not be parsed is kept before a new one replaces it. */
const val FANOTE_ALIASES_UNREADABLE_PATH = ".fanotes/fanote-aliases.unreadable.json"
const val PDF_SIDE_DIR = ".fanotes/pdf-side/"
const val WORKSHEETS_DIR = ".fanotes/worksheets/"
const val INK_ASSETS_DIR = ".fanotes/assets/"

fun isFanotePath(path: String): Boolean = path.endsWith(FANOTE_EXTENSION, ignoreCase = true)

/** `Bio/Zelle.fanote` -> `Bio/Zelle`. */
fun fanoteStem(path: String): String = if (isFanotePath(path)) path.dropLast(FANOTE_EXTENSION.length) else path

/** `.fanotes/pdf-side/<pdf path>.famd`, the desktop's blank side pages of a PDF note. */
fun pdfSidePagesPath(pdfPath: String): String = PDF_SIDE_DIR + pdfPath.trim('/') + FAMD_EXTENSION

/** ISO-8601 UTC with milliseconds, exactly like JavaScript's `Date.prototype.toISOString`. */
private val ISO_MILLIS: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

fun isoMillis(epochMs: Long): String = ISO_MILLIS.format(Instant.ofEpochMilli(epochMs))

/**
 * One legacy note and every file that belongs to it. Paths are vault paths; [markdown]/[famd]/[pdf] that are null do
 * not exist. [kind] decides the archive's main entry.
 */
data class LegacyFamily(
    val kind: FanoteKind,
    /** The file that names the note: `X.md`, `X.markdown`, `X.famd` or `X.pdf`. */
    val main: String,
    val markdown: String? = null,
    val famd: String? = null,
    val pdf: String? = null,
    val sidePages: String? = null,
    /** `.fanotes/worksheets/<id>.*` files of the worksheets this note shows (moved into the archive). */
    val worksheets: List<String> = emptyList(),
    /** `.fanotes/assets/<id>.*` ink records the note's marker points at (copied, they stay in the vault). */
    val assets: List<String> = emptyList(),
    /** The note names a worksheet that has no file: it was deleted, or the sync brings it later. */
    val picturesMissing: Boolean = false,
    /** The same for a file of its ink record. */
    val inkMissing: Boolean = false,
    /** Files of the note that are listed or named, but whose text could not be read. */
    val unread: List<String> = emptyList(),
) {
    val folder: String get() = main.substringBeforeLast('/', "")
    val stem: String get() = main.substringAfterLast('/').substringBeforeLast('.')

    /** `.markdown` when the note came from such a file (kept for convert back). */
    val legacyExtension: String? get() = markdown?.takeIf { it.endsWith(".markdown", ignoreCase = true) }?.let { ".markdown" }

    /** Every file of the family (all go into the archive). */
    fun files(): List<String> = listOfNotNull(markdown, famd, pdf, sidePages) + worksheets + assets

    /** The files a conversion removes from the vault once the archive is verified (ink assets stay: shared, copied). */
    fun movedFiles(): List<String> = listOfNotNull(markdown, famd, pdf, sidePages) + worksheets

    /** Archive entry name -> vault path, in a stable order. */
    fun entryMap(): LinkedHashMap<String, String> {
        val map = LinkedHashMap<String, String>()
        markdown?.let { map[ENTRY_NOTE_MD] = it }
        famd?.let { map[ENTRY_NOTE_FAMD] = it }
        pdf?.let { map[ENTRY_DOCUMENT_PDF] = it }
        sidePages?.let { map[ENTRY_SIDE_PAGES] = it }
        for (file in worksheets) map[DIR_PICTURES + file.removePrefix(WORKSHEETS_DIR)] = file
        for (file in assets) map[DIR_ASSETS + file.removePrefix(INK_ASSETS_DIR)] = file
        return map
    }
}

/**
 * Where each entry of an archive goes when it is written back as a legacy family in [folder] under [stem] (the
 * "convert back" mapping of section 3). Entries outside the mapping (`files/`, unknown ones, `preview.pdf`) map to
 * null: they have no legacy place.
 */
fun legacyPathOf(entry: String, folder: String, stem: String, legacyExtension: String?): String? {
    fun join(leaf: String) = if (folder.isEmpty()) leaf else "$folder/$leaf"
    return when {
        entry == ENTRY_NOTE_MD -> join(stem + (legacyExtension ?: ".md"))
        entry == ENTRY_NOTE_FAMD -> join("$stem$FAMD_EXTENSION")
        entry == ENTRY_DOCUMENT_PDF -> join("$stem.pdf")
        entry == ENTRY_SIDE_PAGES -> pdfSidePagesPath(join("$stem.pdf"))
        entry.startsWith(DIR_PICTURES) && entry.length > DIR_PICTURES.length && '/' !in entry.removePrefix(DIR_PICTURES) ->
            WORKSHEETS_DIR + entry.removePrefix(DIR_PICTURES)
        entry.startsWith(DIR_ASSETS) && entry.length > DIR_ASSETS.length && '/' !in entry.removePrefix(DIR_ASSETS) ->
            INK_ASSETS_DIR + entry.removePrefix(DIR_ASSETS)
        else -> null
    }
}

/** The main legacy path of a converted-back note. */
fun legacyMainPath(kind: FanoteKind, folder: String, stem: String, legacyExtension: String?): String =
    legacyPathOf(kind.main, folder, stem, legacyExtension)!!

private val ID_TOKEN = Regex("""[A-Za-z0-9_-]{6,96}""")

/** The worksheet ids present in the vault, each with its files (`<id>.json`, `<id>.png` ...). */
fun worksheetIndex(io: VaultIo): Map<String, List<String>> {
    val index = HashMap<String, MutableList<String>>()
    for (entry in io.list(WORKSHEETS_DIR.trimEnd('/'))) {
        if (entry.directory) continue
        val leaf = entry.path.substringAfterLast('/')
        val id = leaf.substringBefore('.')
        if (id.isEmpty() || leaf.startsWith('.')) continue
        index.getOrPut(id) { ArrayList() }.add("$WORKSHEETS_DIR$leaf")
    }
    return index
}

private val WORKSHEET_LIST = Regex(""""worksheets"\s*:\s*\[([^\]]*)]""")
private val WORKSHEET_LIST_ID = Regex(""""([A-Za-z0-9_-]{1,96})"""")

/** The worksheets a note says it shows, by its markers and the list in its payload, whether there are files or not. */
private fun namedWorksheets(text: String): List<String> =
    worksheetIdsFromMarkdown(text) + WORKSHEET_LIST.findAll(text).flatMap { list -> WORKSHEET_LIST_ID.findAll(list.groupValues[1]).map { it.groupValues[1] } }

/** Ids of [index] that occur in [texts] (worksheet markers, payload lists, picture records on PDF notes). */
fun referencedWorksheets(texts: List<String>, index: Map<String, List<String>>): List<String> {
    if (index.isEmpty()) return emptyList()
    val found = LinkedHashSet<String>()
    for (text in texts) for (match in ID_TOKEN.findAll(text)) if (match.value in index) found.add(match.value)
    return found.sortedBy { it }.flatMap { id -> index.getValue(id).sorted() }
}

/** The ink record files (`.fanotes/assets/<inkId>.json/.png`) a note body points at. */
fun referencedInkAssets(io: VaultIo, texts: List<String>): List<String> {
    val ids = texts.mapNotNull { noteInkId(it) }.toSortedSet()
    return ids.flatMap { id -> listOf("$INK_ASSETS_DIR$id.json", "$INK_ASSETS_DIR$id.png").filter { io.exists(it) } }
}

private fun textOf(io: VaultIo, path: String): String? = io.readHead(path, 32 * 1024 * 1024)?.bytes?.decodeToString()

/**
 * Collects the family of the note at [main] (an `.md`, `.markdown`, `.famd` or `.pdf` path). [index] is
 * [worksheetIndex] of the vault, passed in so a whole-vault plan lists the folder once. [famdOwner] says whether the
 * `.famd` of the stem belongs to this note (see [planFamilies] for the md + pdf collision).
 */
fun legacyFamilyFor(io: VaultIo, main: String, index: Map<String, List<String>> = worksheetIndex(io), famdOwner: Boolean = true): LegacyFamily {
    val lower = main.lowercase()
    val stemPath = main.substringBeforeLast('.')
    val famdPath = "$stemPath$FAMD_EXTENSION".takeIf { famdOwner && io.exists(it) }
    val kind: FanoteKind
    var markdown: String? = null
    var pdf: String? = null
    var famd: String? = famdPath
    when {
        lower.endsWith(".md") || lower.endsWith(".markdown") -> { kind = FanoteKind.MARKDOWN; markdown = main }
        lower.endsWith(".pdf") -> { kind = FanoteKind.PDF; pdf = main }
        lower.endsWith(FAMD_EXTENSION) -> { kind = FanoteKind.FAMD; famd = main }
        else -> throw IllegalArgumentException("Not a note: $main")
    }
    val side = if (kind == FanoteKind.PDF) pdfSidePagesPath(main).takeIf { io.exists(it) } else null
    val read = listOfNotNull(markdown, famd, side).associateWith { textOf(io, it) }
    val texts = read.values.filterNotNull()
    val assets = referencedInkAssets(io, texts)
    return LegacyFamily(
        kind = kind,
        main = main,
        markdown = markdown,
        famd = famd,
        pdf = pdf,
        sidePages = side,
        worksheets = referencedWorksheets(texts, index),
        assets = assets,
        picturesMissing = texts.any { text -> namedWorksheets(text).any { it !in index } },
        inkMissing = assets.size < 2 * texts.mapNotNull { noteInkId(it) }.distinct().size,
        unread = read.filterValues { it == null }.keys.toList(),
    )
}

/** Entry names this format would refuse are not converted (the family stays legacy; the plan reports it). */
fun familyEntryProblem(family: LegacyFamily): String? =
    family.entryMap().keys.firstNotNullOfOrNull { name -> entryNameProblem(name)?.let { "$name: $it" } }

/** Bytes of a vault file as a random-access source (no full read for vaults that can seek). */
fun VaultIo.sourceOf(path: String): FanoteSource? = openSource(path) ?: read(path)?.let { ByteArrayFanoteSource(it) }

/** Entry names a pack takes from the archive itself (no legacy place): `preview.pdf`, `files/…`, unknown entries. */
fun isArchiveOnlyEntry(name: String): Boolean = name == ENTRY_PREVIEW_PDF || legacyPathOf(name, "", "x", null) == null
