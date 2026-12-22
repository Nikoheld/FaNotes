package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.PAGE_START_WIDTH
import ch.fasrv.fanotes.ink.WRITE_CAP_HEIGHT
import ch.fasrv.fanotes.ink.WRITE_CAP_WIDTH
import ch.fasrv.fanotes.ink.growInkPage
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.study.SPoint
import ch.fasrv.fanotes.study.StudyAnnotation
import ch.fasrv.fanotes.study.StudyCallout
import ch.fasrv.fanotes.study.StudyImage
import ch.fasrv.fanotes.study.StudyLegend
import ch.fasrv.fanotes.study.StudyMeasure
import ch.fasrv.fanotes.study.StudyStamp
import ch.fasrv.fanotes.study.StudyStroke
import ch.fasrv.fanotes.study.StudyTerms
import ch.fasrv.fanotes.study.newAnnotationId
import ch.fasrv.fanotes.study.readStudyAnnotations
import ch.fasrv.fanotes.study.studyAfterSheetGrow
import ch.fasrv.fanotes.study.writeStudyAnnotations
import java.util.UUID
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max

/*
 * "Insert a note into this note" on the tablet, the rules of the desktop's electron/note-insert/core.mjs. Both sheets
 * are grown to one size the way the app grows a page, so ink, folded sections, text boxes, links and study marks keep
 * their paper px; then the source's objects join the note's under new ids, below everything the note holds. No files and
 * no views here, and no change of the note format.
 */

/** Padding above the first text line ([ch.fasrv.fanotes.InkSurfaceView] TEXT_PAD_Y). */
const val INSERT_TEXT_TOP = 78.0
/** Free paper between what the note holds and the inserted part, and below the last thing on the sheet. */
const val INSERT_GAP = 28.0
const val INSERT_TEXT_SLACK = 144.0
private const val INSERT_LAYER_LIMIT = 32
private const val INSERT_ANNOTATION_LIMIT = 600
private const val INSERT_ANNOTATION_IMAGES = 12
private const val INSERT_ANNOTATION_IMAGE_CHARS = 8_000_000
private const val INSERT_TERMS = 80
private const val INSERT_MAX_LINES = 4000
private const val DEFAULT_LAYER = "construction"

/** An insertion that cannot be done; nothing was changed. [message] is the (German) sentence for the user. */
class NoteInsertProblem(val code: String) : IllegalArgumentException(noteInsertMessage(code))

/** The desktop's sentences (src/lib/noteInsert/messages.ts), and two of the tablet's own. */
fun noteInsertMessage(code: String): String = when (code) {
    "source-gone" -> "Die Notiz wurde nicht gefunden. Sie wurde verschoben oder gelöscht."
    "damaged" -> "Diese Notiz ist beschädigt und lässt sich nicht einfügen."
    "not-fanote" -> "Das ist keine .fanote-Notiz."
    "encrypted" -> "Diese Notiz ist verschlüsselt und lässt sich nicht einfügen."
    "newer" -> "Diese Notiz braucht eine neuere FaNotes-Version."
    "story" -> "Geschichten aus dem Schreibmodus lassen sich nicht in eine Notiz einfügen."
    "unreadable" -> "Die Datei konnte nicht gelesen oder geschrieben werden."
    "source-too-big" -> "Diese Notiz ist zu groß zum Einfügen."
    "empty" -> "Diese Notiz ist leer."
    "missing-picture" -> "In dieser Notiz fehlt ein Bild. Es wurde nichts eingefügt."
    "attachment" -> "Diese Notiz enthält einen Anhang, den FaNotes nicht übernehmen kann. Es wurde nichts eingefügt."
    "too-many-boxes" -> "Zusammen wären es mehr als 200 Textfelder. Es wurde nichts eingefügt."
    "too-many-annotations" -> "Zusammen wären es zu viele Lernmarkierungen. Es wurde nichts eingefügt."
    "too-many-layers" -> "Zusammen wären es mehr als 32 Konstruktionsebenen. Es wurde nichts eingefügt."
    "sheet-too-long" -> "Das Blatt würde zu lang. Es wurde nichts eingefügt."
    "sheet-too-wide" -> "Das Blatt würde zu breit. Es wurde nichts eingefügt."
    "too-big" -> "Die Notiz würde zu groß. Es wurde nichts eingefügt."
    "unsaved" -> "Die Notiz ließ sich nicht speichern. Es wurde nichts eingefügt."
    "folded" -> "Klappe in dieser Notiz zuerst alle Abschnitte auf."
    "folded-source" -> "Klappe in der anderen Notiz zuerst alle Abschnitte auf."
    "read-only" -> "Diese Notiz ist schreibgeschützt."
    "note-changed" -> "Die Notiz hat sich gerade geändert. Versuche es noch einmal."
    "switched" -> "Die Notiz wurde gewechselt. Es wurde nichts eingefügt."
    "undo-changed" -> "Der eingefügte Teil wurde seither verändert. Er bleibt stehen, damit nichts verloren geht."
    "redo-changed" -> "Die Notiz hat sich seither verändert. Füge die andere Notiz bitte noch einmal ein."
    "step-gone" -> "Dieses Einfügen lässt sich nicht mehr zurücknehmen."
    "pdf" -> "PDF-Notizen lassen sich auf dem Tablet nicht einfügen. Das geht in FaNotes auf dem Computer."
    "into-pdf" -> "In eine PDF-Notiz lässt sich nur in FaNotes auf dem Computer eine Notiz einfügen."
    "pictures-wide" -> "Mit Bildern geht das auf dem Tablet hier nicht, weil die Blattbreite sie gegen die Schrift verschieben würde. Füge die Notiz in FaNotes auf dem Computer ein."
    "blocks" -> "Unter dem Text dieser Notiz stehen PDF- oder OneNote-Seiten. Hier lässt sich nur auf dem Computer eine Notiz einfügen."
    else -> "Die Notiz konnte nicht eingefügt werden. Es wurde nichts verändert."
}

/** A worksheet of a note: its stored record. */
data class InsertWorksheet(val id: String, val record: JsonValue.Obj) {
    /** Stands in the flow below the text (a PDF, a web page, a picture never placed). */
    val flow: Boolean get() = readSheetPlacement(record) == null
}

/** One note as the insertion reads it: the open note's editor state, or the source as stored. */
class InsertNote(
    val markdown: String,
    val document: InkDocument,
    val payload: JsonValue.Obj,
    val worksheets: List<InsertWorksheet>,
)

/** The note with the other one in it. [worksheets] maps a new worksheet id to the source's and holds its new record. */
class InsertedNote(
    val markdown: String,
    val document: InkDocument,
    val payload: JsonValue.Obj,
    val worksheets: List<NewWorksheet>,
    val placed: PlacedNote,
)

data class NewWorksheet(val id: String, val sourceId: String, val record: JsonValue.Obj)

/** What an insertion added, for its undo and redo. Page px from the sheet's top-left corner. */
class PlacedNote(
    val textBefore: String,
    val textAfter: String,
    /** The one contiguous piece of text that was added, and where. */
    val offset: Int,
    val inserted: String,
    val boxIds: Set<String>,
    val linkIds: Set<String>,
    val annotationIds: Set<String>,
    val termsBefore: List<String>,
    val termsAdded: List<String>,
    /** The added objects, as they stand on the grown sheet. */
    val boxes: List<JsonValue>,
    val links: List<JsonValue>,
    val annotations: List<StudyAnnotation>,
    /** Sheet before and after; its origin says how much paper was put in at the left. */
    val from: Sheet,
    val to: Sheet,
    /** The note's own boxes, links and study marks as they stood before: an undo puts them back exactly. */
    val ownBoxes: List<JsonValue.Obj>,
    val ownLinks: List<JsonValue.Obj>,
    val ownAnnotations: List<StudyAnnotation>,
    /** Top edge of the inserted part, for scrolling there. */
    val top: Double,
)

/** A sheet's size and where its text origin lies on it, all in page px. */
data class Sheet(val width: Double, val height: Double, val originX: Double = 0.0, val originY: Double = 0.0)

fun sheetOf(document: InkDocument) = Sheet(document.sourceWidth, document.sourceHeight, document.originX, document.originY)

// ---- text ----------------------------------------------------------------------------------------------------------

private val INK_MARKER = Regex("""(?:\r?\n)?[ \t]*<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->[ \t]*""")
private val WORKSHEET_MARKER = Regex("""<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->""")
private val TRAILING_MARKERS = Regex("""(?:\s*<!--\s*fanotes-(?:ink|worksheet):[a-zA-Z0-9_-]{1,96}\s*-->)+\s*$""")
private val LEADING_BLANK_LINES = Regex("""^(?:[ \t]*\r?\n)+""")

private fun worksheetIds(text: String): List<String> = WORKSHEET_MARKER.findAll(text).map { it.groupValues[1] }.distinct().toList()

/** Where inserted text goes: after the last written line, before the hidden marker lines that end most notes. */
fun noteInsertionOffset(body: String): Int =
    body.substring(0, TRAILING_MARKERS.find(body)?.range?.first ?: body.length).trimEnd().length

private val MARKDOWN_LINK = Regex("""(!?\[[^\]\n]*]\()(<[^>\n]+>|[^\s)]+)""")
private val WIKI_LINK = Regex("""(!?\[\[)([^\[\]\n|]+)""")
private val CODE_SPAN = Regex("""`+[^`]*`+""")
private val FENCE = Regex("""^\s{0,3}(`{3,}|~{3,})(.*)$""")

/** Code (fences and spans) keeps its text: a link inside it is not a link. */
private fun outsideCode(text: String, replace: (String) -> String): String {
    var fence: String? = null
    return text.split('\n').joinToString("\n") { line ->
        val match = FENCE.find(line)
        val open = fence
        if (match != null && (open == null || (match.groupValues[1][0] == open[0] && match.groupValues[1].length >= open.length && match.groupValues[2].isBlank()))) {
            fence = if (open == null) match.groupValues[1] else null
            return@joinToString line
        }
        if (open != null) return@joinToString line
        val out = StringBuilder()
        var from = 0
        for (span in CODE_SPAN.findAll(line)) {
            out.append(replace(line.substring(from, span.range.first))).append(span.value)
            from = span.range.last + 1
        }
        out.append(replace(line.substring(from))).toString()
    }
}

/**
 * Links of inserted text, written so that they mean the same in the target. [markdownLink] and [wikiLink] get a
 * destination as written and return the one to write, or null to keep it.
 */
fun retargetNoteLinks(text: String, markdownLink: (String) -> String?, wikiLink: (String) -> String?): String = outsideCode(text) { piece ->
    val markdown = MARKDOWN_LINK.replace(piece) { match ->
        val written = match.groupValues[2]
        val next = markdownLink(written.removeSurrounding("<", ">")) ?: return@replace match.value
        match.groupValues[1] + if (next.any { it.isWhitespace() || it == '(' || it == ')' }) "<$next>" else next
    }
    WIKI_LINK.replace(markdown) { match -> wikiLink(match.groupValues[2].trim())?.let { match.groupValues[1] + it } ?: match.value }
}

// ---- objects on the sheet ------------------------------------------------------------------------------------------

private fun items(payload: JsonValue.Obj, key: String): List<JsonValue.Obj> = payload.array(key)?.items?.filterIsInstance<JsonValue.Obj>().orEmpty()

/** Top edge in sheet px of a stored text box or link; with `aspect` it counts in sheet widths. */
private fun topOf(item: JsonValue.Obj, sheet: Sheet): Double =
    (item.double("y") ?: 0.0) * (item.double("aspect")?.takeIf { it > 0.0 }?.let { it * sheet.width } ?: sheet.height)

/** A stored text box or link after its sheet grew from [from] to [to]; fields this app does not know stay. */
private fun moved(item: JsonValue.Obj, from: Sheet, to: Sheet, padX: Double, padY: Double): JsonValue.Obj {
    val next = item.deepCopy() as JsonValue.Obj
    next.put("x", jsonNumber((((item.double("x") ?: 0.0) * from.width + padX) / to.width).coerceIn(0.0, 1.0)))
    next.put("y", jsonNumber(((topOf(item, from) + padY) / to.height).coerceIn(0.0, 1.0)))
    item.double("width")?.let { next.put("width", jsonNumber((it * from.width / to.width).coerceIn(0.12, 0.92))) }
    if (item["aspect"] != null || item["width"] != null) next.put("aspect", jsonNumber((to.height / to.width).coerceIn(0.05, 200.0)))
    return next
}

/** A rough height of a box: lines of about half a character width per px of font. */
private fun boxHeight(box: JsonValue.Obj, sheet: Sheet): Double {
    val size = box.double("fontSize") ?: 16.0
    val perLine = max(6, ((box.double("width") ?: 0.32) * sheet.width / (size * 0.52)).toInt())
    val lines = box.string("text").orEmpty().split('\n').sumOf { max(1, ceil(it.length.toDouble() / perLine).toInt()) }
    return lines * size * 1.5 + 12.0
}

private fun withId(annotation: StudyAnnotation, id: String): StudyAnnotation = when (annotation) {
    is StudyCallout -> annotation.copy(id = id, page = 1)
    is StudyStamp -> annotation.copy(id = id, page = 1)
    is StudyLegend -> annotation.copy(id = id, page = 1)
    is StudyImage -> annotation.copy(id = id, page = 1)
    is StudyStroke -> annotation.copy(id = id, page = 1)
    is StudyMeasure -> annotation.copy(id = id, page = 1)
    is StudyTerms -> annotation
}

private fun annotationYs(annotation: StudyAnnotation): List<Double> = when (annotation) {
    is StudyCallout -> listOf(annotation.ay, annotation.ly)
    is StudyStamp -> listOf(annotation.y)
    is StudyLegend -> listOf(annotation.y)
    is StudyImage -> listOf(annotation.y, annotation.y)
    is StudyStroke -> annotation.pts.map { it.y }
    is StudyMeasure -> annotation.pts.map { it.y }
    is StudyTerms -> emptyList()
}

/** Highest and lowest edge in sheet px of everything that does not flow with the text; null when there is nothing. */
private fun placedSpan(note: InsertNote, annotations: List<StudyAnnotation>): Pair<Double, Double>? {
    val sheet = Sheet(note.document.sourceWidth, note.document.sourceHeight)
    var top = Double.POSITIVE_INFINITY
    var bottom = Double.NEGATIVE_INFINITY
    fun add(from: Double, to: Double) {
        if (from < top) top = from
        if (to > bottom) bottom = to
    }
    for (stroke in note.document.strokes) {
        val reach = max(1.0, stroke.baseWidth) / 2
        for (index in 0 until stroke.pointCount) stroke.y(index).let { add(it * sheet.height - reach, it * sheet.height + reach) }
    }
    for (section in sectionsOf(note.document)) add(section.top * sheet.height, section.bodyTop * sheet.height)
    for (box in items(note.payload, "textFields")) topOf(box, sheet).let { add(it, it + boxHeight(box, sheet)) }
    for (link in items(note.payload, "noteLinks")) topOf(link, sheet).let { add(it, it + 24.0) }
    for (worksheet in note.worksheets) {
        val place = readSheetPlacement(worksheet.record) ?: continue
        add(place.y * PAGE_START_WIDTH, sheetImageBottom(place, readSheetAspect(worksheet.record)) * PAGE_START_WIDTH)
    }
    for (annotation in annotations) {
        val height = if (annotation is StudyImage) annotation.w * sheet.width * annotation.aspect else 24.0
        for (y in annotationYs(annotation)) add(y * sheet.height, y * sheet.height + height)
    }
    return if (bottom.isFinite()) top to bottom else null
}

// ---- new identities ------------------------------------------------------------------------------------------------

private fun layerIdOf(stroke: InkStroke): String? =
    stroke.extras.string("layerId")?.ifEmpty { null } ?: DEFAULT_LAYER.takeIf { (stroke.extras["construction"] as? JsonValue.Bool)?.value == true }

private fun hiddenStrokes(section: InkSection): List<InkStroke> =
    section.hidden?.let { hidden -> hidden.strokes + hidden.sections.flatMap(::hiddenStrokes) }.orEmpty()

/** The construction layers of a page, those only its strokes name included, in their order. */
private fun layersOf(document: InkDocument): List<JsonValue.Obj> {
    val layers = LinkedHashMap<String, JsonValue.Obj>()
    for (item in document.extras.array("constructionLayers")?.items?.filterIsInstance<JsonValue.Obj>().orEmpty().sortedBy { it.double("order") ?: 0.0 }) {
        val id = item.string("id") ?: continue
        if (id.isNotEmpty() && id.length <= 64 && id !in layers) layers[id] = item.deepCopy() as JsonValue.Obj
    }
    for (stroke in document.strokes + sectionsOf(document).flatMap(::hiddenStrokes)) layerIdOf(stroke)?.let { id -> if (id !in layers) layers[id] = newLayer(id) }
    return layers.values.toList()
}

private fun newLayer(id: String) = ch.fasrv.fanotes.json.jsonObject(
    "id" to jsonString(id), "name" to jsonString(""), "visible" to JsonValue.Bool(true), "locked" to JsonValue.Bool(false), "order" to jsonNumber(0.0),
)

private fun freshId(prefix: String) = prefix + UUID.randomUUID().toString().replace("-", "").take(20)

private fun withNewLayer(stroke: InkStroke, layers: Map<String, String>): InkStroke {
    val id = layerIdOf(stroke)
    if (id == null && stroke.extras["id"] == null) return stroke
    val extras = stroke.extras.deepCopy() as JsonValue.Obj
    if (stroke.extras["id"] is JsonValue.Str) extras.put("id", jsonString(freshId("s-")))
    if (id != null) {
        extras.put("construction", JsonValue.Bool(true))
        extras.put("layerId", jsonString(layers.getValue(id)))
    }
    return stroke.copy(extras = extras)
}

private class NewIds(val sections: Map<String, String>, val layers: Map<String, String>, val boxes: Map<String, String>, val worksheets: Map<String, String>)

private fun withNewIds(section: InkSection, ids: NewIds): InkSection = section.copy(
    id = ids.sections.getValue(section.id),
    parentId = section.parentId?.let { ids.sections[it] },
    hidden = section.hidden?.let { hidden ->
        hidden.copy(
            strokes = hidden.strokes.map { withNewLayer(it, ids.layers) },
            sections = hidden.sections.map { withNewIds(it, ids) },
            pictures = hidden.pictures.mapNotNull { entry -> ids.worksheets[entry.id]?.let { entry.copy(id = it) } },
            textBoxes = hidden.textBoxes.mapNotNull { entry -> ids.boxes[entry.id]?.let { entry.copy(id = it) } },
        )
    },
)

private fun allSections(sections: List<InkSection>): List<InkSection> = sections.flatMap { listOf(it) + allSections(it.hidden?.sections.orEmpty()) }

private fun uniqueName(name: String, used: MutableSet<String>): String {
    if (name.isEmpty() || used.add(name)) return name
    var count = 2
    while (!used.add("${name.take(54)} ($count)")) count += 1
    return "${name.take(54)} ($count)"
}

// ---- inserting -----------------------------------------------------------------------------------------------------

/**
 * [source] put below everything [target] holds. [textHeight] is the height in page px the paper gives a Markdown text
 * (0 for a blank one); it is asked with the note's own text and with the joined one, so the empty lines in between are
 * counted in the tablet's own layout. Throws [NoteInsertProblem] before anything is changed.
 */
fun insertNote(target: InsertNote, source: InsertNote, textHeight: (String) -> Double, now: Long = System.currentTimeMillis()): InsertedNote {
    if (source.document.opaqueStrokes.isNotEmpty()) throw NoteInsertProblem("newer")
    val wanted = worksheetIds(source.markdown)
    val sheets = wanted.map { id -> source.worksheets.firstOrNull { it.id == id } ?: throw NoteInsertProblem("missing-picture") }
    val ownAnnotations = readStudyAnnotations(target.payload)
    val sourceAnnotations = readStudyAnnotations(source.payload)
    val sourceBoxes = items(source.payload, "textFields").filter { !it.string("text").isNullOrBlank() }
    val sourceLinks = items(source.payload, "noteLinks")
    val sections = sectionsOf(source.document)
    val strippedText = TRAILING_MARKERS.replace(INK_MARKER.replace(source.markdown, ""), "")
    val text = LEADING_BLANK_LINES.replace(strippedText) { lead -> lead.value.filter { it == '\n' } }.trimEnd().let { if (it.isBlank()) "" else it }
    if (text.isEmpty() && source.document.strokes.isEmpty() && sections.isEmpty() && sourceBoxes.isEmpty() && sourceLinks.isEmpty() && sheets.isEmpty() && sourceAnnotations.isEmpty()) throw NoteInsertProblem("empty")
    val sourceFlows = sheets.any { it.flow }
    // Blocks stand below all text: lines put above them would push them off their ink.
    if (target.worksheets.any { it.flow } && (text.isNotEmpty() || sourceFlows)) throw NoteInsertProblem("blocks")
    checkCounts(target, source, ownAnnotations, sourceAnnotations, sourceBoxes.size)

    val padSource = max(0.0, target.document.originX - source.document.originX)
    val padTarget = max(0.0, source.document.originX - target.document.originX)
    val sourceSpan = placedSpan(InsertNote(source.markdown, source.document, source.payload, sheets), sourceAnnotations)
    val offset = noteInsertionOffset(target.markdown)
    val head = target.markdown.substring(0, offset)
    val rest = target.markdown.substring(offset)
    val ownText = textHeight(head)
    val ownBottom = max(placedSpan(target, ownAnnotations)?.second ?: 0.0, if (ownText > 0.0) INSERT_TEXT_TOP + target.document.originY + ownText else 0.0)
    val sourceTextTop = INSERT_TEXT_TOP + source.document.originY
    val sourceHeight = textHeight(text)

    var newlines = 0
    val padY: Double
    if (ownBottom <= 0.0 && target.document.originY >= source.document.originY) {
        padY = target.document.originY - source.document.originY
    } else if (text.isNotEmpty() || sourceFlows) {
        // Whole empty lines push the part below everything that stands on the sheet.
        val probe = text.ifEmpty { "x" }
        val probeHeight = textHeight(probe)
        fun padFor(count: Int) = INSERT_TEXT_TOP + target.document.originY + textHeight(head + "\n".repeat(count) + probe) - probeHeight - sourceTextTop
        // In a part without text the blocks start where its first line would.
        val partTop = minOf(if (text.isNotEmpty() || sourceFlows) sourceTextTop else Double.POSITIVE_INFINITY, sourceSpan?.first ?: Double.POSITIVE_INFINITY)
        val least = max(ownBottom + INSERT_GAP - partTop, 0.0)
        val start = if (text.isNotEmpty()) 2 else 1
        val first = padFor(start)
        val line = (padFor(start + 8) - first) / 8
        if (!(line > 0.5)) throw NoteInsertProblem("failed")
        newlines = start + max(0, ceil((least - first) / line - 1e-6).toInt())
        if (newlines > INSERT_MAX_LINES) throw NoteInsertProblem("sheet-too-long")
        while (padFor(newlines) < least - 0.01) if (++newlines > INSERT_MAX_LINES) throw NoteInsertProblem("sheet-too-long")
        padY = padFor(newlines)
    } else {
        padY = max(0.0, ownBottom + INSERT_GAP - (sourceSpan?.first ?: 0.0))
    }

    val from = sheetOf(target.document)
    val sourceSheet = Sheet(source.document.sourceWidth, source.document.sourceHeight)
    var to = Sheet(
        max(from.width + padTarget, sourceSheet.width + padSource),
        max(from.height, (sourceSpan?.let { it.second + padY + INSERT_TEXT_SLACK } ?: 0.0)).let { if (it == from.height) it else ceil(it) },
    )
    if (to.height > max(WRITE_CAP_HEIGHT, from.height)) throw NoteInsertProblem("sheet-too-long")
    if (to.width > max(WRITE_CAP_WIDTH, from.width)) throw NoteInsertProblem("sheet-too-wide")
    // Every picture is sized by the width of its sheet: on one that gets wider it moves and grows against the ink. A
    // placed one of the inserted note also gets its place in pages of 900 px (as the desktop measures), which is the same
    // only while the sheet is that wide.
    val pictureWouldMove = (target.worksheets.isNotEmpty() && to.width != from.width) ||
        (sheets.isNotEmpty() && to.width != sourceSheet.width) || (to.width != PAGE_START_WIDTH && sheets.any { !it.flow })
    if (pictureWouldMove) throw NoteInsertProblem("pictures-wide")

    val worksheetIds = sheets.associate { it.id to UUID.randomUUID().toString() }
    val boxIds = sourceBoxes.associate { it.string("id").orEmpty() to freshId("tf-") }
    val layers = layersOf(source.document)
    val ids = NewIds(allSections(sections).associate { it.id to freshId("section-") }, layers.associate { it.string("id").orEmpty() to freshId("l") }, boxIds, worksheetIds)
    val own = growInkPage(target.document, to.width, to.height, padTarget, 0.0)
    val added = growInkPage(source.document, to.width, to.height, padSource, padY)
    val document = joinInk(own, added, layers, ids)
    to = to.copy(originX = own.originX, originY = own.originY)

    fun retargeted(value: String) = WORKSHEET_MARKER.replace(value) { match -> worksheetIds[match.groupValues[1]]?.let { "<!-- fanotes-worksheet:$it -->" } ?: match.value }
    val inText = worksheetIds(text).toSet()
    val tail = wanted.filter { it !in inText }.joinToString("\n") { "<!-- fanotes-worksheet:${worksheetIds.getValue(it)} -->" }
    val chunk = if (text.isNotEmpty()) "\n".repeat(newlines) + retargeted(text) else if (tail.isNotEmpty()) "\n".repeat(newlines) else ""
    val lead = if (tail.isNotEmpty() && (if (chunk.isNotEmpty()) !chunk.endsWith("\n") else head.isNotEmpty())) "\n" else ""
    val piece = chunk + lead + tail
    val inserted = if (piece.isNotEmpty() && (rest.isEmpty() || !(rest.startsWith("\n") || rest.startsWith("\r\n")))) "$piece\n" else piece

    val boxes = sourceBoxes.map { box ->
        moved(box, sourceSheet, to, padSource, padY).also {
            it.put("id", jsonString(boxIds.getValue(box.string("id").orEmpty())))
            it.put("page", jsonNumber(1.0))
            it.put("updatedAt", jsonNumber(now.toDouble()))
            it.fields.remove("side")
        }
    }
    val links = sourceLinks.map { link ->
        moved(link, sourceSheet, to, padSource, padY).also {
            it.put("id", jsonString(freshId("nl-")))
            it.put("page", jsonNumber(1.0))
            it.fields.remove("side")
        }
    }
    val annotations = studyAfterSheetGrow(sourceAnnotations, sourceSheet.width, sourceSheet.height, to.width, to.height, padSource, padY)
        .filter { it !is StudyTerms }.map { withId(it, newAnnotationId()) }
    val termsBefore = ownAnnotations.filterIsInstance<StudyTerms>().firstOrNull()?.list.orEmpty()
    val placed = PlacedNote(
        textBefore = target.markdown,
        textAfter = head + inserted + rest,
        offset = offset,
        inserted = inserted,
        boxIds = boxIds.values.toSet(),
        linkIds = links.mapNotNull { it.string("id") }.toSet(),
        annotationIds = annotations.map { it.id }.toSet(),
        termsBefore = termsBefore,
        termsAdded = sourceAnnotations.filterIsInstance<StudyTerms>().flatMap { it.list } - termsBefore.toSet(),
        boxes = boxes,
        links = links,
        annotations = annotations,
        from = from,
        to = to,
        ownBoxes = items(target.payload, "textFields").map { it.deepCopy() as JsonValue.Obj },
        ownLinks = items(target.payload, "noteLinks").map { it.deepCopy() as JsonValue.Obj },
        ownAnnotations = ownAnnotations,
        top = if (text.isNotEmpty()) sourceTextTop + padY else (sourceSpan?.first ?: 0.0) + padY,
    )
    val worksheets = sheets.map { sheet ->
        val record = sheet.record.deepCopy() as JsonValue.Obj
        val id = worksheetIds.getValue(sheet.id)
        val extension = sheet.record.string("sourceRelativePath").orEmpty().substringAfterLast('.', "")
        record.put("id", jsonString(id))
        record.put("sourceRelativePath", jsonString(".fanotes/worksheets/$id.$extension"))
        record.put("dataRelativePath", jsonString(".fanotes/worksheets/$id.json"))
        readSheetPlacement(sheet.record)?.let { place ->
            writeSheetPlacement(record, place.copy(x = place.x + padSource / PAGE_START_WIDTH, y = place.y + padY / PAGE_START_WIDTH), null)
        }
        NewWorksheet(id, sheet.id, record)
    }
    return InsertedNote(placed.textAfter, document, withPlaced(target.payload, placed, from, to), worksheets, placed)
}

private fun checkCounts(target: InsertNote, source: InsertNote, own: List<StudyAnnotation>, added: List<StudyAnnotation>, boxes: Int) {
    if (boxes > 0 && items(target.payload, "textFields").size + boxes > NOTE_TEXT_FIELD_LIMIT) throw NoteInsertProblem("too-many-boxes")
    val marks = added.filter { it !is StudyTerms }
    if (marks.isNotEmpty() && own.count { it !is StudyTerms } + marks.size + 1 > INSERT_ANNOTATION_LIMIT) throw NoteInsertProblem("too-many-annotations")
    if (added.any { it is StudyImage }) {
        val images = (own + added).filterIsInstance<StudyImage>()
        if (images.size > INSERT_ANNOTATION_IMAGES || images.sumOf { it.src.length } > INSERT_ANNOTATION_IMAGE_CHARS) throw NoteInsertProblem("too-many-annotations")
    }
    if (added.any { it is StudyTerms } && (own + added).filterIsInstance<StudyTerms>().flatMap { it.list }.distinct().size > INSERT_TERMS) throw NoteInsertProblem("too-many-annotations")
    val layers = layersOf(source.document).size
    if (layers > 0 && max(layersOf(target.document).size, 1) + layers > INSERT_LAYER_LIMIT) throw NoteInsertProblem("too-many-layers")
}

/** Two pages of one size as one: the added strokes lie on top, their construction layers come after the note's own. */
private fun joinInk(own: InkDocument, added: InkDocument, addedLayers: List<JsonValue.Obj>, ids: NewIds): InkDocument {
    // A list of its own even when nothing was added: the session then keeps the insertion as one undo step.
    val strokes = ArrayList<InkStroke>(own.strokes.size + added.strokes.size)
    strokes.addAll(own.strokes)
    for (stroke in added.strokes) strokes.add(withNewLayer(stroke, ids.layers))
    val extras = own.extras.deepCopy() as JsonValue.Obj
    if (addedLayers.isNotEmpty()) {
        val list = layersOf(own).ifEmpty { listOf(newLayer(DEFAULT_LAYER)) }
        val used = list.mapNotNull { it.string("name")?.ifEmpty { null } }.toMutableSet()
        val joined = list + addedLayers.map { layer ->
            (layer.deepCopy() as JsonValue.Obj).also {
                it.put("id", jsonString(ids.layers.getValue(layer.string("id").orEmpty())))
                it.put("name", jsonString(uniqueName(layer.string("name").orEmpty(), used)))
            }
        }
        joined.forEachIndexed { order, layer -> layer.put("order", jsonNumber(order.toDouble())) }
        extras.put("constructionLayers", JsonValue.Arr(joined.toMutableList()))
        val active = extras.string("activeConstructionLayer")
        if (list.none { it.string("id") == active }) extras.put("activeConstructionLayer", jsonString(list.first().string("id").orEmpty()))
    }
    val words = listOf(own.extras.string("searchTranscript"), added.extras.string("searchTranscript")).filter { !it.isNullOrBlank() }
    if (words.isNotEmpty()) extras.put("searchTranscript", jsonString(words.joinToString("\n")))
    val page = own.copy(strokes = strokes, extras = extras)
    val sections = sectionsOf(added)
    return if (sections.isEmpty()) page else withSections(page, sectionsOf(own) + sections.map { withNewIds(it, ids) })
}

// ---- undo and redo -------------------------------------------------------------------------------------------------

private fun put(payload: JsonValue.Obj, key: String, values: List<JsonValue>) {
    if (values.isEmpty()) payload.fields.remove(key) else payload.put(key, JsonValue.Arr(values.toMutableList()))
}

/** A stored box or link that stays where it is on the paper while its sheet changes from [from] to [to]. */
private fun carried(item: JsonValue.Obj, from: Sheet, to: Sheet) = moved(item, from, to, to.originX - from.originX, to.originY - from.originY)

/** A study mark that stays where it is on the paper; unlike a grow, the change may also take paper away. */
private fun carried(mark: StudyAnnotation, from: Sheet, to: Sheet): StudyAnnotation {
    fun x(value: Double) = ((value * from.width + to.originX - from.originX) / to.width).coerceIn(0.0, 1.0)
    fun y(value: Double) = ((value * from.height + to.originY - from.originY) / to.height).coerceIn(0.0, 1.0)
    return when (mark) {
        is StudyCallout -> mark.copy(ax = x(mark.ax), ay = y(mark.ay), lx = x(mark.lx), ly = y(mark.ly))
        is StudyStamp -> mark.copy(x = x(mark.x), y = y(mark.y))
        is StudyLegend -> mark.copy(x = x(mark.x), y = y(mark.y))
        is StudyImage -> mark.copy(x = x(mark.x), y = y(mark.y), w = (mark.w * from.width / to.width).coerceIn(0.05, 1.0))
        is StudyStroke -> mark.copy(pts = mark.pts.map { SPoint(x(it.x), y(it.y)) })
        is StudyMeasure -> mark.copy(pts = mark.pts.map { SPoint(x(it.x), y(it.y)) })
        is StudyTerms -> mark
    }
}

private fun pointsOf(mark: StudyAnnotation): List<SPoint> = when (mark) {
    is StudyCallout -> listOf(SPoint(mark.ax, mark.ay), SPoint(mark.lx, mark.ly))
    is StudyStamp -> listOf(SPoint(mark.x, mark.y))
    is StudyLegend -> listOf(SPoint(mark.x, mark.y))
    is StudyImage -> listOf(SPoint(mark.x, mark.y), SPoint(mark.x + mark.w, mark.y))
    is StudyStroke -> mark.pts
    is StudyMeasure -> mark.pts
    is StudyTerms -> emptyList()
}

/** [mark] with what it says and looks like now, at the place [original] has. */
private fun placedAs(mark: StudyAnnotation, original: StudyAnnotation): StudyAnnotation = when {
    mark is StudyCallout && original is StudyCallout -> mark.copy(ax = original.ax, ay = original.ay, lx = original.lx, ly = original.ly)
    mark is StudyStamp && original is StudyStamp -> mark.copy(x = original.x, y = original.y)
    mark is StudyLegend && original is StudyLegend -> mark.copy(x = original.x, y = original.y)
    mark is StudyImage && original is StudyImage -> mark.copy(x = original.x, y = original.y, w = original.w)
    mark is StudyStroke && original is StudyStroke -> mark.copy(pts = original.pts)
    mark is StudyMeasure && original is StudyMeasure -> mark.copy(pts = original.pts)
    else -> mark
}

/** Half a page px: the same place, whatever the rounding of the fractions did. */
private const val SAME_PLACE = 0.5

/** Each point's place from the text origin, in page px. */
private fun paperPx(points: List<SPoint>, sheet: Sheet) = points.map { it.x * sheet.width - sheet.originX to it.y * sheet.height - sheet.originY }

private fun samePlaces(a: List<Pair<Double, Double>>, b: List<Pair<Double, Double>>) =
    a.size == b.size && a.indices.all { abs(a[it].first - b[it].first) <= SAME_PLACE && abs(a[it].second - b[it].second) <= SAME_PLACE }

private fun paperPx(item: JsonValue.Obj, sheet: Sheet) = listOf(
    (item.double("x") ?: 0.0) * sheet.width - sheet.originX to topOf(item, sheet) - sheet.originY,
    (item.double("width") ?: 0.0) * sheet.width to 0.0,
)

private fun offSheet(x: Double, y: Double, sheet: Sheet) = x < -SAME_PLACE || y < -SAME_PLACE || x > sheet.width + SAME_PLACE || y > sheet.height + SAME_PLACE

/**
 * A box or link of the note that stays, back on the sheet of before. One that was not moved since the insertion gets
 * exactly its old numbers; one that was moved or added since keeps its place on the paper.
 */
private fun home(item: JsonValue.Obj, original: JsonValue.Obj?, placed: PlacedNote, current: Sheet): JsonValue.Obj {
    if (original != null) {
        val written = carried(original, placed.from, placed.to)
        // As the insertion wrote it (the sheet grew without moving it), or on the same paper px (it grew and moved it).
        val unmoved = listOf("x", "y", "width").all { item.double(it) == written.double(it) } || samePlaces(paperPx(item, current), paperPx(original, placed.from))
        if (unmoved) {
            val next = item.deepCopy() as JsonValue.Obj
            for (key in listOf("x", "y", "width", "aspect")) original.fields[key]?.let { next.put(key, it) } ?: next.fields.remove(key)
            return next
        }
    }
    val x = (item.double("x") ?: 0.0) * current.width - current.originX + placed.from.originX
    // Put down since on the room the insertion made: the old sheet has no place for it.
    if (offSheet(x, topOf(item, current) - current.originY + placed.from.originY, placed.from)) throw NoteInsertProblem("undo-changed")
    return carried(item, current, placed.from)
}

private fun home(mark: StudyAnnotation, original: StudyAnnotation?, placed: PlacedNote, current: Sheet): StudyAnnotation {
    if (original != null) {
        val unmoved = pointsOf(mark) == pointsOf(carried(original, placed.from, placed.to)) || samePlaces(paperPx(pointsOf(mark), current), paperPx(pointsOf(original), placed.from))
        if (unmoved) return placedAs(mark, original)
    }
    val anchors = if (mark is StudyImage) pointsOf(mark).take(1) else pointsOf(mark)
    if (paperPx(anchors, current).any { offSheet(it.first + placed.from.originX, it.second + placed.from.originY, placed.from) }) throw NoteInsertProblem("undo-changed")
    return carried(mark, current, placed.from)
}

/**
 * [payload] with the note's own boxes, links and marks carried from the sheet [current] to [target], and the inserted
 * ones added from the sheet they were planned on.
 */
private fun withPlaced(payload: JsonValue.Obj, placed: PlacedNote, current: Sheet, target: Sheet, again: Long? = null): JsonValue.Obj {
    val next = payload.deepCopy() as JsonValue.Obj
    val boxes = placed.boxes.filterIsInstance<JsonValue.Obj>().map { box ->
        carried(box, placed.to, target).also { added ->
            // A redo is newer than the delete its undo recorded, here and on every other device.
            again?.let { added.put("updatedAt", jsonNumber(it.toDouble())) }
        }
    }
    put(next, "textFields", items(next, "textFields").map { carried(it, current, target) } + boxes)
    put(next, "noteLinks", items(next, "noteLinks").map { carried(it, current, target) } + placed.links.filterIsInstance<JsonValue.Obj>().map { carried(it, placed.to, target) })
    if (placed.boxIds.isNotEmpty()) next.array("textFieldTombstones")?.items?.let { stones -> put(next, "textFieldTombstones", stones.filter { (it as? JsonValue.Obj)?.string("id") !in placed.boxIds }) }
    val own = readStudyAnnotations(next).map { carried(it, current, target) }
    if (own.isEmpty() && placed.annotations.isEmpty() && placed.termsAdded.isEmpty()) return next
    val terms = own.filterIsInstance<StudyTerms>().flatMap { it.list } + placed.termsAdded
    val all = own.filter { it !is StudyTerms } + placed.annotations.map { carried(it, placed.to, target) } + if (terms.isEmpty()) emptyList() else listOf(StudyTerms(terms.distinct()))
    return writeStudyAnnotations(next, all)
}

/**
 * The note's text without the inserted piece. What was typed elsewhere since stays; when the piece itself was edited
 * this refuses, so nothing is lost.
 */
private fun textWithout(text: String, placed: PlacedNote): String {
    if (text.trimEnd() == placed.textAfter.trimEnd()) return placed.textBefore
    if (placed.inserted.isBlank()) return text
    val before = placed.textAfter.substring(0, placed.offset)
    val after = placed.textAfter.substring(placed.offset + placed.inserted.length)
    // The same note inserted twice leaves the same text twice: the one with this insertion's surroundings is meant.
    var best = -1
    var score = -1
    var tie = false
    var at = text.indexOf(placed.inserted)
    while (at >= 0) {
        val same = text.substring(0, at).commonSuffixWith(before).length + text.substring(at + placed.inserted.length).commonPrefixWith(after).length
        if (same > score) { best = at; score = same; tie = false } else if (same == score) tie = true
        at = text.indexOf(placed.inserted, at + 1)
    }
    if (best < 0 || tie) throw NoteInsertProblem("undo-changed")
    return text.removeRange(best, best + placed.inserted.length)
}

/** Somebody wrote in an inserted text box or callout since. One that was only moved goes with the rest. */
private fun placedTextEdited(payload: JsonValue.Obj, placed: PlacedNote): Boolean {
    val boxes = placed.boxes.filterIsInstance<JsonValue.Obj>().associate { it.string("id") to it.string("text") }
    val callouts = placed.annotations.filterIsInstance<StudyCallout>().associate { it.id to it.text }
    fun String?.plain() = orEmpty().replace("\r\n", "\n").trimEnd()
    return items(payload, "textFields").any { box -> box.string("id").let { it in boxes && boxes[it].plain() != box.string("text").plain() } } ||
        readStudyAnnotations(payload).any { it is StudyCallout && it.id in callouts && callouts[it.id].plain() != it.text.plain() }
}

/**
 * Text and payload of the note after the insertion is undone (the ink goes back with its own undo step). [current] is
 * the sheet the note's objects are on now: it may have grown since the insertion.
 */
fun withoutInsertedNote(text: String, payload: JsonValue.Obj, placed: PlacedNote, current: Sheet = placed.to, now: Long = System.currentTimeMillis()): Pair<String, JsonValue.Obj> {
    if (placedTextEdited(payload, placed)) throw NoteInsertProblem("undo-changed")
    val markdown = textWithout(text, placed)
    val next = payload.deepCopy() as JsonValue.Obj
    val gone = items(next, "textFields").filter { it.string("id") in placed.boxIds }
    fun back(key: String, added: Set<String>, own: List<JsonValue.Obj>) {
        val originals = own.associateBy { it.string("id") }
        put(next, key, items(next, key).filter { it.string("id") !in added }.map { home(it, originals[it.string("id")], placed, current) })
    }
    back("textFields", placed.boxIds, placed.ownBoxes)
    back("noteLinks", placed.linkIds, placed.ownLinks)
    if (gone.isNotEmpty()) {
        // As on the desktop: a window or device that still has a removed box does not bring it back.
        val removed = gone.map { NoteTextFieldTombstone(it.string("id").orEmpty(), max(now, (it.double("updatedAt") ?: 0.0).toLong() + 1)) }
        val stones = removed + parseNoteTextFieldTombstones(next.array("textFieldTombstones")).filter { stone -> removed.none { it.id == stone.id } }
        next.put("textFieldTombstones", noteTextFieldTombstonesJson(stones.take(NOTE_TEXT_FIELD_TOMBSTONE_LIMIT)))
    }
    val annotations = readStudyAnnotations(next)
    if (annotations.isEmpty()) return markdown to next
    val originals = placed.ownAnnotations.filter { it !is StudyTerms }.associateBy { it.id }
    val kept = annotations.filter { it.id !in placed.annotationIds }.mapNotNull { item ->
        if (item !is StudyTerms) home(item, originals[item.id], placed, current)
        else item.list.filter { it !in placed.termsAdded }.let { if (it.isEmpty()) null else StudyTerms(it) }
    }
    return markdown to writeStudyAnnotations(next, kept)
}

/**
 * Text and payload after a redo; refused when the note's text is no longer the one the part was planned below. The
 * note's objects are on the sheet [current]; the ink's redo brought back the sheet [target].
 */
fun withInsertedNoteAgain(text: String, payload: JsonValue.Obj, placed: PlacedNote, current: Sheet = placed.from, target: Sheet = placed.to, now: Long = System.currentTimeMillis()): Pair<String, JsonValue.Obj> {
    if (text.trimEnd() != placed.textBefore.trimEnd()) throw NoteInsertProblem("redo-changed")
    return placed.textAfter to withPlaced(payload, placed, current, target, now)
}

/** The insertions of the open note, each tied to its ink undo step (like [SectionTextBoxHistory]). One per loaded note. */
class NoteInsertHistory(private val limit: Int = 20) {
    private class Entry(val inkStamp: Long, val placed: PlacedNote)

    private val undo = ArrayDeque<Entry>()
    private val redo = ArrayDeque<Entry>()
    var key: String? = null
        private set

    fun reset(key: String?) {
        this.key = key
        undo.clear()
        redo.clear()
    }

    /** [inkStamp] is the session's undo stamp right after the insertion. */
    fun record(inkStamp: Long, placed: PlacedNote) {
        redo.clear()
        undo.addLast(Entry(inkStamp, placed))
        if (undo.size > limit) undo.removeFirst()
    }

    /** The insertion the next ink undo takes back, if it is one. */
    fun undoable(inkStamp: Long): PlacedNote? = undo.lastOrNull()?.takeIf { it.inkStamp == inkStamp }?.placed
    fun undone() { undo.removeLastOrNull()?.let(redo::addLast) }

    /** The insertion the ink step [inkStamp] belongs to, right after an ink redo. */
    fun redoable(inkStamp: Long): PlacedNote? = redo.lastOrNull()?.takeIf { it.inkStamp == inkStamp }?.placed
    fun redone() { redo.removeLastOrNull()?.let(undo::addLast) }
}
