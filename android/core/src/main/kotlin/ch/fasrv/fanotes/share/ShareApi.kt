package ch.fasrv.fanotes.share

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.security.SecureRandom

import kotlin.math.ceil

import kotlin.math.min
import kotlin.math.roundToInt

/*
 * Public note links, matching `fanotes/src/lib/sync/share.ts` and the server `fanotes-site/share-api.mjs`.
 * This is not vault sync: the link id (32 hex characters) is the capability, the body is readable on purpose.
 * Android uploads copies and live links. Editable shares (mode "edit") are not offered here yet.
 * Every link has an owner key (X-FaNotes-Share-Owner), kept only in this device's link list: the server takes
 * changes and the stop of a link only with it, so somebody who has the link can read it but not rewrite or end it.
 */

const val SHARE_ORIGIN = "https://fanotes.fasrv.ch"
const val SHARE_API_PATH = "/api/v1/share"
const val SHARE_VIEW_PATH = "/share/"

/** Server limits (`share-api.mjs`). A note over them is refused before anything leaves the device. */
const val SHARE_MAX_NOTES = 400
const val SHARE_MAX_NOTE_CHARS = 500_000
const val SHARE_MAX_TITLE_CHARS = 300
const val SHARE_MAX_PATH_CHARS = 512
const val SHARE_MAX_BODY_BYTES = 8 * 1024 * 1024
/** The same numbers as `fanotes-site/share-limits.mjs` (its test compares them). */
const val SHARE_INK_STROKES = 20_000
const val SHARE_INK_POINTS = 240_000
const val SHARE_INK_POINTS_PER_STROKE = 500
const val SHARE_TEXT_FIELDS = 200
const val SHARE_TEXT_FIELD_CHARS = 8000

/** What a server from before takes. It cuts more without a word, so more is sent in a version it refuses ([sharePayloadVersion]). */
const val SHARE_INK_STROKES_V1 = 2500
const val SHARE_INK_POINTS_V1 = 40_000
const val SHARE_SECTIONS = 80

enum class ShareMode(val wire: String) {
    COPY("copy"),
    LIVE("live"),
    ;

    companion object {
        fun fromWire(value: String?): ShareMode? = entries.firstOrNull { it.wire == value }
    }
}

data class ShareHttpRequest(val method: String, val url: String, val headers: Map<String, String>, val body: String)
data class ShareHttpResponse(val status: Int, val body: String)

/** The only thing the platform supplies. Throws [java.io.IOException] when the server cannot be reached. */
fun interface ShareTransport {
    fun exchange(request: ShareHttpRequest): ShareHttpResponse
}

/** [tooLarge]: the link cannot hold the note; sending the same again would not help. */
class ShareException(message: String, val status: Int = 0, val tooLarge: Boolean = false) : Exception(message)

data class ShareInkStroke(val color: String, val width: Double, val opacity: Double, val points: List<Pair<Double, Double>>)
data class ShareInkSection(val id: String, val top: Double, val bodyTop: Double)
data class ShareInk(val width: Int, val height: Int, val strokes: List<ShareInkStroke>, val sections: List<ShareInkSection> = emptyList())
data class ShareTextField(val page: Int, val x: Double, val y: Double, val width: Double, val fontSize: Int, val text: String)
data class ShareTextColumn(
    val originX: Int,
    val originY: Int,
    val column: Int = SHARE_COLUMN,
    val padX: Int = SHARE_PAD_X,
    val padY: Int = SHARE_PAD_Y,
    val fontSize: Int = SHARE_FONT_SIZE,
    val lineHeight: Double = SHARE_LINE_HEIGHT,
)

data class ShareNote(
    val path: String,
    val title: String,
    val content: String,
    val ink: ShareInk? = null,
    val textFields: List<ShareTextField> = emptyList(),
    val textColumn: ShareTextColumn? = null,
    /** The note has more handwriting or text boxes than a link takes ([shareInkFrom], [shareTextFieldsFrom]). Not sent. */
    val inkCut: Boolean = false,
    val textCut: Boolean = false,
    /** Handwriting of the name stays out: this is not the one it belongs to ([ch.fasrv.fanotes.vault.shareFilesOf]). Not sent. */
    val inkLeftOut: Boolean = false,
)

private const val SHARE_COLUMN = 820
private const val SHARE_PAD_X = 72
private const val SHARE_PAD_Y = 78
private const val SHARE_FONT_SIZE = 16
private const val SHARE_LINE_HEIGHT = 1.72
private const val SHARE_TEXT_SLACK = 144
private const val SHEET_MAX_HEIGHT = 80_000

private val HELD_ENTRY = Regex("^[0-9a-f]{12}(\\.[0-9a-f]{12})?$")
private val HEX_COLOR = Regex("^#[0-9a-fA-F]{6}$")
private val HTML_COMMENT = Regex("<!--.*?-->", RegexOption.DOT_MATCHES_ALL)

fun createShareId(random: java.util.Random = SecureRandom()): String {
    val bytes = ByteArray(16)
    random.nextBytes(bytes)
    return bytes.joinToString("") { "%02x".format(it) }
}

fun isShareId(value: String) = Regex("^[a-f0-9]{32}$").matches(value)

fun shareViewUrl(id: String, origin: String = SHARE_ORIGIN) =
    "${origin.trimEnd('/')}$SHARE_VIEW_PATH?id=${java.net.URLEncoder.encode(id, "UTF-8")}"

fun shareApiUrl(id: String, origin: String = SHARE_ORIGIN) =
    "${origin.trimEnd('/')}$SHARE_API_PATH/${java.net.URLEncoder.encode(id, "UTF-8")}"

private val SHARE_HEADERS = mapOf("Accept" to "application/json", "X-FaNotes-Share" to "1")

const val SHARE_OWNER_HEADER = "X-FaNotes-Share-Owner"
private val OWNER_KEY = Regex("^[A-Za-z0-9_-]{32,64}$")

fun isShareOwnerKey(value: String) = OWNER_KEY.matches(value)

/** A new owner key: 32 random bytes, base64url without padding (as the desktop's createShareOwnerKey). */
fun createShareOwnerKey(random: java.util.Random = SecureRandom()): String {
    val bytes = ByteArray(32)
    random.nextBytes(bytes)
    return java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}

private fun ownerHeader(ownerKey: String) = if (isShareOwnerKey(ownerKey)) mapOf(SHARE_OWNER_HEADER to ownerKey) else emptyMap()

/** Title the viewer shows: the first Markdown heading, else the file name without its ending. */
fun shareNoteTitle(path: String, content: String): String {
    for (line in content.lineSequence()) {
        val heading = Regex("^#{1,6}\\s+(.+?)\\s*$").find(line)
        if (heading != null) return heading.groupValues[1].trim()
    }
    val base = path.replace('\\', '/').trim('/').substringAfterLast('/').ifEmpty { path }
    return ch.fasrv.fanotes.vault.withoutNoteEnding(base)
}

private fun unit(value: Double) = (value.coerceIn(-0.25, 1.25) * 10000).roundToInt() / 10000.0

private fun thin(points: List<Pair<Double, Double>>, budget: Int): List<Pair<Double, Double>> {
    if (points.size <= budget) return points
    val step = ceil(points.size.toDouble() / budget).toInt()
    val kept = points.filterIndexed { index, _ -> index % step == 0 }.toMutableList()
    // The end of a stroke stays, within the budget.
    if (kept.last() != points.last()) { if (kept.size < budget) kept += points.last() else kept[kept.lastIndex] = points.last() }
    return kept
}

private fun thinnedSize(size: Int, budget: Int): Int {
    if (size <= budget) return size
    val step = (size + budget - 1) / budget
    return min(budget, (size + step - 1) / step + if ((size - 1) % step == 0) 0 else 1)
}

/** The most points one stroke may keep so that all of them go out: a full page gets coarser, no stroke is left off. */
private fun pointBudget(sizes: List<Int>): Int {
    var budget = SHARE_INK_POINTS_PER_STROKE
    while (budget > 2 && sizes.sumOf { thinnedSize(it, budget) } > SHARE_INK_POINTS) budget = maxOf(2, budget * 9 / 10)
    return budget
}

/**
 * The public drawing of a note's ink: strokes as 0-1 of the page, open bands only. A band that is collapsed
 * on this device keeps its ink hidden in the note; it is not part of the link (the desktop opens such bands first).
 */
fun shareInkFrom(document: InkDocument, heightPx: Double = document.sourceHeight): ShareInk? {
    val drawn = sharedStrokes(document)
    val strokes = mutableListOf<ShareInkStroke>()
    val budget = pointBudget(drawn.take(SHARE_INK_STROKES).map { it.points.size })
    val scale = if (heightPx > document.sourceHeight) document.sourceHeight / heightPx else 1.0
    for (stroke in drawn) {
        if (strokes.size >= SHARE_INK_STROKES) break
        val raw = stroke.points.map { unit(it.x) to unit(it.y * scale) }
        val kept = thin(raw, budget)
        strokes += ShareInkStroke(
            color = if (HEX_COLOR.matches(stroke.color)) stroke.color else "#20222b",
            width = stroke.baseWidth.coerceIn(0.1, 48.0),
            opacity = (stroke.opacity ?: 1.0).coerceIn(0.08, 1.0),
            points = kept,
        )
    }
    val sections = sectionsOf(document).filter { !it.collapsed }.take(SHARE_SECTIONS).map {
        ShareInkSection(it.id.take(64), unit(it.top * scale), unit(it.bodyTop * scale))
    }.filter { it.bodyTop > it.top }
    if (strokes.isEmpty() && sections.isEmpty()) return null
    val width = document.sourceWidth.takeIf { it in 200.0..24000.0 }?.roundToInt() ?: 900
    val height = heightPx.takeIf { it in 200.0..SHEET_MAX_HEIGHT.toDouble() }?.roundToInt() ?: 1273
    return ShareInk(width, height, strokes, sections)
}

private fun sharedStrokes(document: InkDocument) =
    document.strokes.filter { it.symbolId == null && it.figurePaths.isEmpty() && it.points.isNotEmpty() }

/** Typed text boxes of the `textFields` array of a famd payload, the way the server accepts them. */
fun shareTextFieldsFrom(payload: JsonValue.Obj?): List<ShareTextField> {
    val items = payload?.array("textFields")?.items ?: return emptyList()
    val out = mutableListOf<ShareTextField>()
    for (item in items) {
        val obj = item as? JsonValue.Obj ?: continue
        val text = obj.string("text")?.take(SHARE_TEXT_FIELD_CHARS) ?: continue
        if (text.isBlank()) continue
        val page = obj.double("page")?.takeIf { it % 1.0 == 0.0 && it in 1.0..10000.0 }?.toInt() ?: 1
        val fontSize = obj.double("fontSize")?.takeIf { it % 1.0 == 0.0 && it in 10.0..48.0 }?.toInt() ?: 16
        out += ShareTextField(
            page = page,
            x = (obj.double("x") ?: 0.5).coerceIn(0.0, 1.0),
            y = (obj.double("y") ?: 0.5).coerceIn(0.0, 1.0),
            width = (obj.double("width") ?: 0.32).coerceIn(0.12, 0.92),
            fontSize = fontSize,
            text = text,
        )
        if (out.size >= SHARE_TEXT_FIELDS) break
    }
    return out
}

/**
 * One note of a link from its Markdown and the companion `.famd` payload. The text column and the sheet height
 * follow `sharePageFromCompanion`: the sheet grows at the bottom until the typed lines fit, and every mark keeps
 * its place on the page.
 */
fun shareNoteFrom(path: String, content: String, document: InkDocument?, payload: JsonValue.Obj?): ShareNote {
    val fields = shareTextFieldsFrom(payload)
    val hasInk = document != null && document.strokes.any { it.symbolId == null && it.figurePaths.isEmpty() }
    var ink: ShareInk? = null
    var column: ShareTextColumn? = null
    if (document != null) {
        val origin = ShareTextColumn(min(20000.0, document.originX).roundToInt(), min(20000.0, document.originY).roundToInt())
        val lines = content.replace("\r\n", "\n").split('\n').size
        val needed = ceil(origin.originY + origin.padY + lines * origin.fontSize * origin.lineHeight + SHARE_TEXT_SLACK)
        val height = if (hasInk && needed > document.sourceHeight && document.sourceHeight < SHEET_MAX_HEIGHT) {
            min(needed, SHEET_MAX_HEIGHT.toDouble())
        } else {
            document.sourceHeight
        }
        ink = shareInkFrom(document, height)
        if (ink != null || fields.isNotEmpty()) column = origin
    } else if (fields.isNotEmpty()) {
        column = ShareTextColumn(0, 0)
    }
    val inkCut = document != null && sharedStrokes(document).size > (ink?.strokes?.size ?: 0)
    val typed = payload?.array("textFields")?.items.orEmpty().mapNotNull { (it as? JsonValue.Obj)?.string("text")?.takeIf(String::isNotBlank) }
    val textCut = typed.size > fields.size || typed.any { it.length > SHARE_TEXT_FIELD_CHARS }
    return ShareNote(path.trim('/'), shareNoteTitle(path, content), content, ink, fields, column, inkCut, textCut)
}

/**
 * Whether [note] says enough to tell it from another one. A new note of the same name starts blank or with its title
 * only, so equal bytes of that kind prove nothing; handwriting, a text box or a line of its own does.
 */
fun tellsNoteApart(note: ShareNote): Boolean {
    if (note.ink?.strokes?.isNotEmpty() == true || note.textFields.isNotEmpty()) return true
    val name = ch.fasrv.fanotes.vault.withoutNoteEnding(note.path.substringAfterLast('/'))
    val lines = note.content.replace(HTML_COMMENT, "").lines().map { it.trim() }.filter { it.isNotEmpty() }
    val title = lines.firstOrNull()?.let { it.startsWith("#") || it.equals(name, ignoreCase = true) } == true
    return lines.size > if (title) 1 else 0
}

/** The points as text already: a tree of objects takes some 100 MB for a full page of 240,000 points. */
private fun pointsJson(points: List<Pair<Double, Double>>) = JsonValue.Num(
    buildString(points.size * 24 + 2) {
        append('[')
        points.forEachIndexed { index, (x, y) ->
            if (index > 0) append(',')
            append("{\"x\":").append(jsonNumber(x).raw).append(",\"y\":").append(jsonNumber(y).raw).append('}')
        }
        append(']')
    },
    0.0,
)

fun shareNoteJson(note: ShareNote): JsonValue.Obj {
    val obj = jsonObject(
        "path" to jsonString(note.path),
        "title" to jsonString(note.title),
        "content" to jsonString(note.content),
    )
    note.ink?.let { ink ->
        obj.put(
            "ink",
            jsonObject(
                "width" to jsonNumber(ink.width.toDouble()),
                "height" to jsonNumber(ink.height.toDouble()),
                "strokes" to JsonValue.Arr(
                    ink.strokes.map { stroke ->
                        jsonObject(
                            "color" to jsonString(stroke.color),
                            "width" to jsonNumber(stroke.width),
                            "opacity" to jsonNumber(stroke.opacity),
                            "points" to pointsJson(stroke.points),
                        ) as JsonValue
                    }.toMutableList(),
                ),
            ).also { json ->
                if (ink.sections.isNotEmpty()) {
                    json.put(
                        "sections",
                        JsonValue.Arr(
                            ink.sections.map {
                                jsonObject("id" to jsonString(it.id), "top" to jsonNumber(it.top), "bodyTop" to jsonNumber(it.bodyTop)) as JsonValue
                            }.toMutableList(),
                        ),
                    )
                }
            },
        )
    }
    if (note.textFields.isNotEmpty()) {
        obj.put(
            "textFields",
            JsonValue.Arr(
                note.textFields.map {
                    jsonObject(
                        "page" to jsonNumber(it.page.toDouble()),
                        "x" to jsonNumber(it.x),
                        "y" to jsonNumber(it.y),
                        "width" to jsonNumber(it.width),
                        "fontSize" to jsonNumber(it.fontSize.toDouble()),
                        "text" to jsonString(it.text),
                    ) as JsonValue
                }.toMutableList(),
            ),
        )
    }
    val column = note.textColumn
    if (column != null && (note.ink != null || note.textFields.isNotEmpty())) {
        obj.put(
            "textColumn",
            jsonObject(
                "originX" to jsonNumber(column.originX.toDouble()),
                "originY" to jsonNumber(column.originY.toDouble()),
                "column" to jsonNumber(column.column.toDouble()),
                "padX" to jsonNumber(column.padX.toDouble()),
                "padY" to jsonNumber(column.padY.toDouble()),
                "fontSize" to jsonNumber(column.fontSize.toDouble()),
                "lineHeight" to jsonNumber(column.lineHeight),
            ),
        )
    }
    return obj
}

private const val FIRST_LINE_CHARS = 80
private val MARKDOWN_IMAGE = Regex("!\\[[^\\]]*]\\([^)]*\\)")
private val MARKDOWN_LINK = Regex("\\[([^\\]]*)]\\([^)]*\\)")
private val LINE_MARKS = Regex("^\\s*(#{1,6}\\s+|>\\s*|[-*+]\\s+(\\[[ xX]]\\s+)?)|\\*\\*|`")

/**
 * The first line of [note] that says something, without its Markdown marks, else of its text boxes: what tells an owner
 * which note this is, where its path does not. Null: it has no typed text.
 */
fun shareFirstLine(note: ShareNote): String? {
    val lines = note.content.replace(HTML_COMMENT, "").lines()
    // Front matter says nothing to a reader.
    val end = if (lines.firstOrNull()?.trim() == "---") lines.drop(1).indexOfFirst { it.trim() == "---" } else -1
    val line = (lines.drop(if (end < 0) 0 else end + 2).asSequence() + note.textFields.asSequence().flatMap { it.text.lineSequence() })
        .map { it.replace(MARKDOWN_IMAGE, "").replace(MARKDOWN_LINK, "$1").replace(LINE_MARKS, "").trim() }
        .firstOrNull { text -> text.any(Char::isLetterOrDigit) } ?: return null
    return if (line.length <= FIRST_LINE_CHARS) line else line.take(FIRST_LINE_CHARS).trimEnd(Char::isHighSurrogate).trimEnd() + "…"
}

/** The desktop's words for a link that stands still until its owner says what it shall show (ShareSettingsPage.tsx). */
const val SHARE_RESUME = "Wieder aktualisieren"
const val SHARE_STANDS_STILL = "Wird nicht aktualisiert: Unter diesem Namen liegt vielleicht eine andere Notiz. Der letzte Stand bleibt geteilt."
const val SHARE_THERE_NOW = "Dort liegt jetzt: {1}"
const val SHARE_THERE_NOW_ONE = "Dort liegt jetzt: {1} (1 Notiz)"
const val SHARE_THERE_NOW_MANY = "Dort liegt jetzt: {1} ({2} Notizen)"
const val SHARE_STANDS_STILL_LARGE = "Wird nicht aktualisiert: für eine Freigabe zu groß. Der letzte Stand bleibt geteilt."
const val SHARE_FIRST_LINE = "Erste Zeile: „{1}“"
const val SHARE_NO_TYPED_TEXT = "Diese Notiz hat keinen getippten Text."
const val SHARE_QUESTION = "Soll der Link ab jetzt das zeigen? Wer ihn hat, kann es dann lesen."
const val SHARE_YES = "Ja, zeigen"
const val SHARE_NOTHING_THERE = "Dort liegt gerade nichts, was sich teilen lässt."
const val SHARE_CHANGED_THERE = "Dort hat sich inzwischen etwas geändert. Bitte prüfe es noch einmal."

/** Refuses what the server would refuse, so the user hears it before anything is sent. */
fun shareProblem(notes: List<ShareNote>): String? {
    if (notes.isEmpty()) return "Es gibt nichts zu teilen."
    if (notes.size > SHARE_MAX_NOTES) return "Ein Link kann höchstens $SHARE_MAX_NOTES Notizen enthalten."
    for (note in notes) {
        // Never a part of a note: it would look like all of it.
        if (note.content.length > SHARE_MAX_NOTE_CHARS || note.inkCut || note.textCut) return "„${note.title.take(40)}“ ist für einen Link zu gross."
        if (note.path.length > SHARE_MAX_PATH_CHARS) return "Der Pfad von „${note.title.take(40)}“ ist zu lang."
    }
    return null
}

/** 2 for a note above what a server from before takes: that one refuses it (400) instead of cutting it. */
fun sharePayloadVersion(notes: List<ShareNote>): Int {
    val large = notes.any { note ->
        val strokes = note.ink?.strokes.orEmpty()
        strokes.size > SHARE_INK_STROKES_V1 || strokes.sumOf { it.points.size } > SHARE_INK_POINTS_V1
    }
    return if (large) 2 else 1
}

fun sharePayloadJson(id: String, mode: ShareMode, rootPath: String, title: String, notes: List<ShareNote>, updatedAt: String): String {
    val kind = if (notes.size == 1 && notes[0].path == rootPath.trim('/')) "note" else "folder"
    return jsonObject(
        "schemaVersion" to jsonNumber(sharePayloadVersion(notes).toDouble()),
        "id" to jsonString(id),
        "mode" to jsonString(mode.wire),
        "kind" to jsonString(kind),
        "rootPath" to jsonString(rootPath.trim('/')),
        "title" to jsonString(title.take(SHARE_MAX_TITLE_CHARS)),
        "notes" to JsonValue.Arr(notes.map { shareNoteJson(it) as JsonValue }.toMutableList()),
        "updatedAt" to jsonString(updatedAt),
    ).stringify()
}

fun buildShareUpload(id: String, body: String, origin: String = SHARE_ORIGIN, ownerKey: String = "") = ShareHttpRequest(
    "PUT",
    shareApiUrl(id, origin),
    SHARE_HEADERS + ("Content-Type" to "application/json") + ownerHeader(ownerKey),
    body,
)

fun buildShareFetch(id: String, origin: String = SHARE_ORIGIN) = ShareHttpRequest("GET", shareApiUrl(id, origin), SHARE_HEADERS, "")

fun buildShareRevoke(id: String, origin: String = SHARE_ORIGIN, ownerKey: String = "") =
    ShareHttpRequest("DELETE", shareApiUrl(id, origin), SHARE_HEADERS + ownerHeader(ownerKey), "")

const val SHARE_TOO_LARGE = "Die Freigabe ist zu gross."

/** What the person sees for a refused request. The server's own German message is used when it sent one. */
fun shareErrorMessage(status: Int, body: String): String {
    val server = runCatching { (parseJson(body) as? JsonValue.Obj)?.string("error") }.getOrNull()
    if (!server.isNullOrBlank() && server.length < 200) return server
    return when (status) {
        413 -> SHARE_TOO_LARGE
        429 -> "Zu viele Anfragen. Bitte später erneut versuchen."
        410 -> "Diese Freigabe wurde beendet."
        else -> "Freigabe wurde nicht angenommen ($status)."
    }
}

/** One remembered link of this device. The list is the only place the id is kept; the server cannot list links. */
data class ShareLinkRecord(
    val id: String,
    val link: String,
    val title: String,
    val rootPath: String,
    val mode: ShareMode,
    val kind: String,
    val createdAt: String,
    val stopped: Boolean = false,
    /** Empty for a link made before owner keys; [withOwnerKeys] gives it one, which the server adopts on the next change. */
    val ownerKey: String = "",
    /** The archive the root note was converted into, remembered at the conversion or the last upload from it. */
    val archive: String = "",
    /** An archive that had the old root name while the root was still a file of its own: another note, never followed. */
    val otherArchive: String = "",
    /** The vault the root is in: the same path in another folder is another note. Empty in a record from before. */
    val vault: String = "",
    /**
     * Which archive the link was made for: its `created`, which stays through edits and renames. A path says nothing
     * about that, another note can have it later. Empty for a loose file and in a record from before.
     */
    val identity: String = "",
    /**
     * The bytes of the root while it is a file of its own ([ch.fasrv.fanotes.vault.looseContentProof]): the only proof
     * that an archive found under its old name came from it. Empty when they tell nothing ([tellsNoteApart]). Like
     * every field here it stays on this device.
     */
    val source: String = "",
    /** Size and time of the files [source] was read from. */
    val sourceStamp: String = "",
    /** The last automatic upload sent nothing because the note is unknown or unreadable; the server keeps its last version. */
    val notUpdated: Boolean = false,
    /** [notUpdated] only because the note could not be found: finding it again takes the label off. */
    val targetUnknown: Boolean = false,
    /**
     * The link stands still because it does not take what is at its path for what it shared, so only the owner can say
     * that it is. A failed upload or a server that cannot be asked never sets this.
     */
    val unrecognised: Boolean = false,
    /** The last upload sent nothing because the note is more than a link holds. */
    val tooLarge: Boolean = false,
    /** The link shows only a part of the handwriting or of the text boxes: sent by an app version from before. */
    val inkCut: Boolean = false,
    val textCut: Boolean = false,
    /** The link goes without the handwriting of the name: it is the PDF's, or for a PDF the note's or nobody can say whose. */
    val inkLeftOut: Boolean = false,
    /** A folder link's notes, so that another folder under the old name is told apart. */
    val folder: ShareFolderMemory = ShareFolderMemory(),
    /** A one-note link from before identities: the note found while the server could not be asked. */
    val candidate: ShareCandidate? = null,
)

/** What a link leaves out or why it stands still, as the lines the share screens show (German catalog keys). */
fun shareCutMessages(record: ShareLinkRecord): List<String> {
    val folder = record.kind == "folder"
    return listOfNotNull(
        if (record.tooLarge) SHARE_STANDS_STILL_LARGE else null,
        if (!record.inkCut) null else if (folder) SHARE_FOLDER_INK_CUT else SHARE_INK_CUT,
        if (!record.textCut) null else if (folder) SHARE_FOLDER_TEXT_CUT else SHARE_TEXT_CUT,
        if (!record.inkLeftOut) null else if (folder) SHARE_FOLDER_INK_LEFT_OUT
        else if (record.rootPath.endsWith(".pdf", ignoreCase = true)) ch.fasrv.fanotes.vault.SHARE_PDF_ALONE else SHARE_INK_LEFT_OUT,
    )
}

const val SHARE_INK_CUT = "Diese Notiz hat mehr Handschrift, als ein Link zeigen kann. Im Link fehlt ein Teil."
const val SHARE_TEXT_CUT = "Diese Notiz hat mehr Text in Textfeldern, als ein Link zeigen kann. Im Link fehlt ein Teil."
const val SHARE_INK_LEFT_OUT = "Die Handschrift unter dem Namen dieser Notiz fehlt im Link: Sie gehört zum PDF mit demselben Namen."
const val SHARE_FOLDER_INK_LEFT_OUT = "Bei einer Notiz in diesem Ordner fehlt die Handschrift im Link: Sie gehört zum PDF mit demselben Namen."
const val SHARE_FOLDER_INK_CUT = "Eine Notiz in diesem Ordner hat mehr Handschrift, als ein Link zeigen kann. Im Link fehlt ein Teil."
const val SHARE_FOLDER_TEXT_CUT = "Eine Notiz in diesem Ordner hat mehr Text in Textfeldern, als ein Link zeigen kann. Im Link fehlt ein Teil."

fun parseShareDirectory(raw: String?): List<ShareLinkRecord> {
    if (raw.isNullOrBlank()) return emptyList()
    val items = runCatching { (parseJson(raw) as? JsonValue.Obj)?.array("shares")?.items }.getOrNull() ?: return emptyList()
    return items.mapNotNull { item ->
        val obj = item as? JsonValue.Obj ?: return@mapNotNull null
        val id = obj.string("id")?.takeIf(::isShareId) ?: return@mapNotNull null
        val mode = ShareMode.fromWire(obj.string("mode")) ?: return@mapNotNull null
        ShareLinkRecord(
            id = id,
            link = obj.string("link") ?: shareViewUrl(id),
            title = obj.string("title").orEmpty(),
            rootPath = obj.string("rootPath").orEmpty(),
            mode = mode,
            kind = if (obj.string("kind") == "folder") "folder" else "note",
            createdAt = obj.string("createdAt").orEmpty(),
            stopped = obj.bool("stopped") == true,
            ownerKey = obj.string("ownerKey")?.takeIf(::isShareOwnerKey).orEmpty(),
            archive = obj.string("archive").orEmpty(),
            otherArchive = obj.string("otherArchive").orEmpty(),
            vault = obj.string("vault").orEmpty(),
            identity = obj.string("identity").orEmpty(),
            source = obj.string("source").orEmpty(),
            sourceStamp = obj.string("sourceStamp").orEmpty(),
            notUpdated = obj.bool("notUpdated") == true,
            targetUnknown = obj.bool("targetUnknown") == true,
            unrecognised = obj.bool("unrecognised") == true,
            tooLarge = obj.bool("tooLarge") == true,
            inkCut = obj.bool("inkCut") == true,
            textCut = obj.bool("textCut") == true,
            inkLeftOut = obj.bool("inkLeftOut") == true,
            folder = ShareFolderMemory(
                held = obj.string("held").orEmpty().split(' ').filter(HELD_ENTRY::matches).take(SHARE_HELD_NOTES),
                lostAt = obj.double("lostAt")?.toLong() ?: 0,
                lostLeft = obj.double("lostLeft")?.toInt() ?: 0,
                gone = obj.bool("gone") == true,
                shrunk = obj.bool("shrunk") == true,
            ),
            candidate = obj.obj("candidate")?.let { found ->
                ShareCandidate(found.string("identity") ?: return@let null, found.string("print") ?: return@let null)
            },
        )
    }.take(200)
}

/**
 * Links of this device that have no owner key yet (made by an app version without keys) get one. The server stores
 * it with the next change or stop of the link; until then the link is read-only for everybody.
 */
fun withOwnerKeys(shares: List<ShareLinkRecord>, newKey: () -> String = { createShareOwnerKey() }): List<ShareLinkRecord> =
    shares.map { if (!it.stopped && !isShareOwnerKey(it.ownerKey)) it.copy(ownerKey = newKey()) else it }

fun serializeShareDirectory(shares: List<ShareLinkRecord>): String = jsonObject(
    "shares" to JsonValue.Arr(
        shares.take(200).map {
            jsonObject(
                "id" to jsonString(it.id),
                "link" to jsonString(it.link),
                "title" to jsonString(it.title),
                "rootPath" to jsonString(it.rootPath),
                "mode" to jsonString(it.mode.wire),
                "kind" to jsonString(it.kind),
                "createdAt" to jsonString(it.createdAt),
                "stopped" to JsonValue.Bool(it.stopped),
                "ownerKey" to jsonString(it.ownerKey),
                "archive" to jsonString(it.archive),
                "otherArchive" to jsonString(it.otherArchive),
                "vault" to jsonString(it.vault),
                "identity" to jsonString(it.identity),
                "source" to jsonString(it.source),
                "sourceStamp" to jsonString(it.sourceStamp),
                "notUpdated" to JsonValue.Bool(it.notUpdated),
                "targetUnknown" to JsonValue.Bool(it.targetUnknown),
                "unrecognised" to JsonValue.Bool(it.unrecognised),
                "tooLarge" to JsonValue.Bool(it.tooLarge),
                "inkCut" to JsonValue.Bool(it.inkCut),
                "textCut" to JsonValue.Bool(it.textCut),
                "inkLeftOut" to JsonValue.Bool(it.inkLeftOut),
                "held" to jsonString(it.folder.held.joinToString(" ")),
                "lostAt" to jsonNumber(it.folder.lostAt.toDouble()),
                "lostLeft" to jsonNumber(it.folder.lostLeft.toDouble()),
                "gone" to JsonValue.Bool(it.folder.gone),
                "shrunk" to JsonValue.Bool(it.folder.shrunk),
            ).also { json ->
                it.candidate?.let { found -> json.put("candidate", jsonObject("identity" to jsonString(found.identity), "print" to jsonString(found.print))) }
            } as JsonValue
        }.toMutableList(),
    ),
).stringify()

/** Newest first; a link with the same id replaces the old row. */
fun rememberShare(shares: List<ShareLinkRecord>, record: ShareLinkRecord): List<ShareLinkRecord> =
    listOf(record) + shares.filter { it.id != record.id }

fun markShareStopped(shares: List<ShareLinkRecord>, id: String): List<ShareLinkRecord> =
    shares.map { if (it.id == id) it.copy(stopped = true) else it }

/**
 * The conversion of [vault] turned [legacy] into [archive], and the old file is gone: the note links of that file
 * remember the archive and its [identity]. An archive they already follow stays.
 */
fun rememberConverted(shares: List<ShareLinkRecord>, vault: String, legacy: String, archive: String, identity: String = ""): List<ShareLinkRecord> = shares.map {
    if (it.stopped || it.kind == "folder" || it.archive.isNotEmpty() || it.vault != vault || it.rootPath.trim('/') != legacy.trim('/')) it
    else it.copy(archive = archive, identity = identity)
}

/** The conversion was taken back and [legacy] is that note's file again. */
fun forgetArchive(shares: List<ShareLinkRecord>, vault: String, legacy: String): List<ShareLinkRecord> = shares.map {
    if (it.kind == "folder" || it.vault != vault || it.rootPath.trim('/') != legacy.trim('/')) it
    else it.copy(archive = "", identity = "", sourceStamp = "")
}

/**
 * Whether the archive with [found] as its `created`, now at the place the link means, is the note the link was made
 * for. A link that has no identity yet and was made on a file of its own takes it only with [proof]
 * ([ch.fasrv.fanotes.vault.archiveContentProof]) equal to [ShareLinkRecord.source]; without that it is unknown. A link
 * made on an archive itself, from before identities, has nothing here to go by: only the server's page can say
 * ([pageShows]), a date or a name cannot.
 */
fun ShareLinkRecord.isNoteOf(found: String, proof: () -> String?): Boolean = when {
    identity.isNotEmpty() -> found == identity
    !ch.fasrv.fanotes.vault.isFanotePath(rootPath.trim('/')) -> source.isNotEmpty() && proof() == source
    else -> false
}

/** Live links whose root is the saved note, or a folder that contains it. */
fun liveSharesFor(
    shares: List<ShareLinkRecord>,
    notePath: String,
    /** The file a share's root means now ([ch.fasrv.fanotes.vault.shareFileOf]), or null when unknown: a link made before the conversion names the old file. */
    fileOf: (ShareLinkRecord) -> String? = { it.rootPath.trim('/') },
): List<ShareLinkRecord> {
    val path = notePath.trim('/')
    return shares.filter { share ->
        val root = share.rootPath.trim('/')
        !share.stopped && share.mode == ShareMode.LIVE &&
            (root == path || if (share.kind == "folder") path.startsWith("$root/") else fileOf(share) == path)
    }
}

/** Uploads one prepared body. Returns the record the device remembers. */
fun publishShare(
    transport: ShareTransport,
    id: String,
    mode: ShareMode,
    rootPath: String,
    notes: List<ShareNote>,
    now: String,
    origin: String = SHARE_ORIGIN,
    ownerKey: String = "",
    /** The root as it is sent. The record keeps [rootPath], the file on this device. */
    sentRoot: String = rootPath,
): ShareLinkRecord {
    shareProblem(notes)?.let { throw ShareException(it, tooLarge = notes.isNotEmpty()) }
    val title = if (notes.size == 1) notes[0].title else rootPath.trim('/').substringAfterLast('/')
    val body = sharePayloadJson(id, mode, sentRoot, title, notes, now)
    if (body.toByteArray(Charsets.UTF_8).size > SHARE_MAX_BODY_BYTES) throw ShareException(SHARE_TOO_LARGE, tooLarge = true)
    val response = transport.exchange(buildShareUpload(id, body, origin, ownerKey))
    // 400 to version 2: a server from before, which cannot take a note of this size whole.
    if (response.status == 413 || (response.status == 400 && sharePayloadVersion(notes) == 2)) throw ShareException(SHARE_TOO_LARGE, response.status, tooLarge = true)
    if (response.status !in 200..299) throw ShareException(shareErrorMessage(response.status, response.body), response.status)
    // Sent without a key, the server makes one and answers it: keep it, or this device could not stop the link.
    val issued = runCatching { (parseJson(response.body) as? JsonValue.Obj)?.string("ownerKey") }.getOrNull()
    val key = if (isShareOwnerKey(ownerKey)) ownerKey else issued?.takeIf(::isShareOwnerKey).orEmpty()
    return ShareLinkRecord(
        id = id,
        link = shareViewUrl(id, origin),
        title = title,
        rootPath = rootPath.trim('/'),
        mode = mode,
        kind = if (notes.size == 1 && notes[0].path == sentRoot.trim('/')) "note" else "folder",
        createdAt = now,
        ownerKey = key,
    )
}

fun stopShare(transport: ShareTransport, id: String, origin: String = SHARE_ORIGIN, ownerKey: String = "") {
    val response = transport.exchange(buildShareRevoke(id, origin, ownerKey))
    if (response.status >= 400) throw ShareException("Freigabe konnte nicht beendet werden (${response.status}).", response.status)
}

/** Whether a link still answers: 200 yes, 404/410 gone. Used to refresh the list. */
fun shareStillActive(transport: ShareTransport, id: String, origin: String = SHARE_ORIGIN): Boolean? {
    val response = transport.exchange(buildShareFetch(id, origin))
    return when {
        response.status == 404 || response.status == 410 -> false
        response.status in 200..299 -> true
        else -> null
    }
}

