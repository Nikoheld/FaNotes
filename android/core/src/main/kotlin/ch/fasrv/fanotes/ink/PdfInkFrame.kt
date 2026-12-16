package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.famd.inkHasMarks
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.round

/*
 * Which frame a PDF note's ink lives in, and the one-time move of ink the tablet app wrote in its old frame.
 *
 * Every client places PDF ink the way the desktop shows it (see [desktopPdfInkPages]). Two things decide where a page
 * sits in that frame besides the sheet size:
 *  - `pdfFrame` (payload key, desktop `fanotes/src/lib/pdfFrame.ts`): 1 = legacy, the page is drawn without its own
 *    /Rotate; 2 = page, drawn with it. No marker: legacy when the note already holds ink, text boxes or annotations
 *    (or a side-pages file exists), page otherwise. The frames differ only for PDFs with a turned page.
 *  - `ink.pdfLayout` (additive): the column, top padding, gap and page border a writer laid the pages out with, the
 *    column centred in `sourceWidth`. The desktop writes it on every PDF-note save (fanotes/src/lib/pdfInkSheet.ts).
 *    Readers prefer it to guessing the column from the sheet height.
 */

/** The desktop's two ink frames for PDF notes. */
enum class PdfInkFrame { LEGACY, PAGE }

/** The `pdfFrame` marker of a payload: 1, 2 or null. */
fun pdfFrameMarker(payload: JsonValue.Obj?): Int? {
    val value = payload?.double("pdfFrame") ?: return null
    return when (value) { 1.0 -> 1; 2.0 -> 2; else -> null }
}

/** Desktop `noteHoldsPlacedContent`: ink marks, a text box with text, or an annotation with content. */
fun payloadHoldsPlacedContent(payload: JsonValue.Obj?): Boolean {
    if (payload == null) return false
    if (inkHasMarks(payload["ink"])) return true
    val fields = payload.array("textFields")?.items.orEmpty()
    if (fields.any { ((it as? JsonValue.Obj)?.string("text") ?: "").isNotBlank() }) return true
    return payload.array("annotations")?.items.orEmpty().any { item ->
        val obj = item as? JsonValue.Obj ?: return@any false
        obj.string("kind") != "terms" || (obj.array("list")?.items?.size ?: 0) > 0
    }
}

/** The frame a note's ink is read in, decided exactly as the desktop decides it (`resolvePdfFrame` in main.cjs). */
fun resolvePdfInkFrame(payload: JsonValue.Obj?, sidePagesExist: Boolean = false): PdfInkFrame = when (pdfFrameMarker(payload)) {
    1 -> PdfInkFrame.LEGACY
    2 -> PdfInkFrame.PAGE
    else -> if (sidePagesExist || payloadHoldsPlacedContent(payload)) PdfInkFrame.LEGACY else PdfInkFrame.PAGE
}

/**
 * The marker a save should add, or null to leave the payload as it is. The desktop records the frame of an unmarked
 * note as soon as it opens a PDF with a turned page, so a blank note is not read as an old one once its first stroke
 * is saved; Android does the same, deciding from the note as it was opened.
 */
fun pdfFrameMarkerToRecord(openedPayload: JsonValue.Obj?, pdfHasOwnTurn: Boolean, sidePagesExist: Boolean = false): Int? {
    if (!pdfHasOwnTurn || pdfFrameMarker(openedPayload) != null) return null
    return if (resolvePdfInkFrame(openedPayload, sidePagesExist) == PdfInkFrame.LEGACY) 1 else 2
}

/** One page as Android's PdfRenderer reports it: [width] and [height] with the page's own /Rotate ([turn]) applied. */
data class PdfRenderedPage(val width: Double, val height: Double, val turn: Int = 0)

private fun ratioOf(width: Double, height: Double) = if (width > 0 && height > 0 && width.isFinite() && height.isFinite()) height / width else 1.414

/** Height over width of the page as PdfRenderer draws it (its /Rotate applied). */
fun PdfRenderedPage.renderedAspect(): Double = ratioOf(width, height)

/** True when the frame shows this page differently from PdfRenderer: legacy frame and a quarter turn of 90 or 270. */
fun PdfRenderedPage.swapsInFrame(frame: PdfInkFrame) = frame == PdfInkFrame.LEGACY && (turn / 90) % 2 != 0

/** Height over width of every page as the note's frame shows it. */
fun pdfFrameAspects(pages: List<PdfRenderedPage>, frame: PdfInkFrame): List<Double> = pages.map { page ->
    if (page.swapsInFrame(frame)) ratioOf(page.height, page.width) else page.renderedAspect()
}

/**
 * Clockwise degrees to turn PdfRenderer's bitmap of [page] by so it shows the page as [frame] does: in the legacy
 * frame the page's own /Rotate is undone, in the page frame nothing changes.
 */
fun pdfFrameBitmapTurn(page: PdfRenderedPage, frame: PdfInkFrame): Int =
    if (frame == PdfInkFrame.LEGACY) (360 - (page.turn % 360 + 360) % 360) % 360 else 0

// ---- explicit layout (written by the desktop, read here) -------------------------------------------------------

/** `ink.pdfLayout`: how a writer laid the pages out. The column is centred in the sheet like on the desktop. */
data class PdfInkLayoutPin(
    val column: Double,
    val top: Double = DESKTOP_PDF_PAPER_TOP,
    val gap: Double = PDF_PAGE_GAP,
    val border: Double = DESKTOP_PDF_PAGE_BORDER,
)

const val PDF_INK_LAYOUT_KEY = "pdfLayout"

/** Reads `ink.pdfLayout`; null when it is absent or any part of it is out of range. */
fun readPdfInkLayoutPin(value: JsonValue?): PdfInkLayoutPin? {
    val obj = value as? JsonValue.Obj ?: return null
    val column = obj.double("column")?.takeIf { it.isFinite() && it in 100.0..4000.0 } ?: return null
    fun part(key: String, fallback: Double): Double? {
        val raw = obj[key] ?: return fallback
        return (raw as? JsonValue.Num)?.value?.takeIf { it.isFinite() && it in 0.0..400.0 }
    }
    return PdfInkLayoutPin(
        column = column,
        top = part("top", DESKTOP_PDF_PAPER_TOP) ?: return null,
        gap = part("gap", PDF_PAGE_GAP) ?: return null,
        border = part("border", DESKTOP_PDF_PAGE_BORDER)?.takeIf { it * 2 < column } ?: return null,
    )
}

fun InkDocument.pdfLayoutPin(): PdfInkLayoutPin? = readPdfInkLayoutPin(extras[PDF_INK_LAYOUT_KEY])

/** Where every page sits for this ink document: the pinned layout when there is one, else the desktop's measured one. */
fun pdfNoteInkPages(document: InkDocument, frameAspects: List<Double>): List<PdfInkPage> =
    desktopPdfInkPages(document.sourceWidth, document.sourceHeight, frameAspects, document.pdfLayoutPin())

// ---- the frame Android writes ------------------------------------------------------------------------------------

/**
 * Sheet width Android gives a PDF note it writes first: the desktop sheet at a 1400 px window, the case the desktop
 * layout was measured in. Any width at least as wide as the column works, since the column is centred; 900 is avoided
 * because it is the old tablet frame's width, and the margin beside the column is wider than the write margin.
 */
const val ANDROID_PDF_SHEET_WIDTH = 1114.0

/** The desktop sheet height for [frameAspects] with the default column and no write room below the pages. */
fun desktopPdfSheetHeight(frameAspects: List<Double>, column: Double = DESKTOP_PDF_COLUMN_DEFAULT): Double {
    if (frameAspects.isEmpty()) return PAGE_START_HEIGHT
    return DESKTOP_PDF_PAPER_TOP + frameAspects.sumOf { column * it.coerceAtLeast(0.1) } +
        PDF_PAGE_GAP * (frameAspects.size - 1) + DESKTOP_PDF_PAPER_BOTTOM
}

/** Sheet size of a PDF note without ink: the desktop frame with the default column. */
fun canonicalPdfInkSheet(frameAspects: List<Double>): Pair<Double, Double> =
    ANDROID_PDF_SHEET_WIDTH to desktopPdfSheetHeight(frameAspects)

// ---- the old tablet frame ------------------------------------------------------------------------------------------

/** The tablet app laid out at most this many pages, from the top-left corner, 900 wide (before this change). */
const val LEGACY_TABLET_PDF_PAGE_CAP = 40
/** Recorded in `ink` when the old tablet frame was moved to the desktop frame; the move never runs twice. */
const val LEGACY_TABLET_MIGRATION_KEY = "androidPdfFrameMove"
private const val LEGACY_TABLET_FROM = "tablet-stack-900"

/**
 * True when [document] still carries ink the tablet app wrote in its old frame, judged by the sheet that frame left
 * behind: exactly [PAGE_START_WIDTH] wide and as tall as the 900-wide stack of the first 40 pages (as PdfRenderer
 * measured them), plus whole steps of [GROW_STEP_Y] that a write near the top added. The desktop's sheet is always
 * 54 px taller than its own page stack and a whole number of pixels, and a sheet the tablet grew at the bottom is a
 * plain multiple of 144 that the desktop can produce as well: such sheets are not matched, so no note is moved on a
 * guess. Notes moved once carry [LEGACY_TABLET_MIGRATION_KEY].
 */
fun isLegacyTabletPdfInk(document: InkDocument, renderedAspects: List<Double>): Boolean {
    if (document.strokes.isEmpty() || renderedAspects.isEmpty()) return false
    if (document.extras.fields.containsKey(LEGACY_TABLET_MIGRATION_KEY) || document.pdfLayoutPin() != null) return false
    if (abs(document.sourceWidth - PAGE_START_WIDTH) > 0.01) return false
    val stack = pdfStackHeight(layoutPdfStack(PAGE_START_WIDTH, renderedAspects.take(LEGACY_TABLET_PDF_PAGE_CAP)))
    if (stack <= 0) return false
    val steps = (document.sourceHeight - stack) / GROW_STEP_Y
    val whole = round(steps)
    return whole >= 0 && abs(steps - whole) * GROW_STEP_Y <= 0.05
}

/** The old tablet layout of the first 40 pages for a sheet of [sourceHeight]: what that frame put where. */
fun legacyTabletPdfInkPages(sourceHeight: Double, renderedAspects: List<Double>): List<PdfInkPage> =
    pdfInkPages(sourceHeight, hasStrokes = true, heightOverWidth = renderedAspects.take(LEGACY_TABLET_PDF_PAGE_CAP))

/**
 * Moves ink from the old tablet frame to the desktop frame with the default column: every point keeps its spot on its
 * page (turned with the page when the note's frame shows the page without its /Rotate), gaps map onto gaps, and ink
 * beside or below the pages keeps its distance in page units. The sheet widens or grows when ink lies beyond it.
 * Records the old sheet in [LEGACY_TABLET_MIGRATION_KEY] so [revertLegacyTabletPdfMove] can undo it exactly.
 */
fun moveLegacyTabletPdfInk(document: InkDocument, pages: List<PdfRenderedPage>, frame: PdfInkFrame, now: String): InkDocument {
    val rendered = pages.map { it.renderedAspect() }
    val count = minOf(LEGACY_TABLET_PDF_PAGE_CAP, pages.size)
    val old = legacyTabletPdfInkPages(document.sourceHeight, rendered)
    val oldWidth = document.sourceWidth
    val oldHeight = document.sourceHeight
    val turns = pages.take(count).map { if (frame == PdfInkFrame.LEGACY) it.turn else 0 }
    val frameAspects = pdfFrameAspects(pages, frame)
    // Page-local spots first; the new sheet's size depends on how far ink reaches beside the pages.
    fun local(x: Double, y: Double) = sheetToPageSpot(x * oldWidth, y * oldHeight, old.take(count), turns, toFrame = true)
    val spots = document.strokes.map { stroke -> stroke.points.map { local(it.x, it.y) } }
    val sectionSpots = sectionsOf(document).map { local(0.5, it.top) to local(0.5, it.bodyTop) }
    val all = spots.flatten() + sectionSpots.flatMap { listOf(it.first, it.second) }
    val column = DESKTOP_PDF_COLUMN_DEFAULT
    val inner = column - 2 * DESKTOP_PDF_PAGE_BORDER
    val uMax = all.maxOfOrNull { it.u } ?: 1.0
    val uMin = all.minOfOrNull { it.u } ?: 0.0
    // The column is centred: wide enough that (width - column) / 2 + border + u * inner stays inside 0..width.
    val width = max(
        ANDROID_PDF_SHEET_WIDTH,
        max(2 * (DESKTOP_PDF_PAGE_BORDER + uMax * inner) - column + 2, column - 2 * (DESKTOP_PDF_PAGE_BORDER + uMin * inner) + 2),
    ).let { kotlin.math.ceil(it) }
    var height = desktopPdfSheetHeight(frameAspects, column)
    val fresh = desktopPdfInkPages(width, height, frameAspects, PdfInkLayoutPin(column))
    val placed = all.maxOfOrNull { pageSpotToSheet(it, fresh.take(count), turns).second } ?: 0.0
    if (placed + 1 > height) height = kotlin.math.ceil(placed + 1)
    val target = desktopPdfInkPages(width, height, frameAspects, PdfInkLayoutPin(column)).take(count)
    fun sheet(spot: PageSpot): Pair<Double, Double> {
        val (px, py) = pageSpotToSheet(spot, target, turns)
        return px / width to py.coerceAtLeast(0.0) / height
    }
    val strokes = document.strokes.mapIndexed { index, stroke ->
        stroke.copy(points = stroke.points.mapIndexed { at, point ->
            val (x, y) = sheet(spots[index][at])
            point.copy(x = x, y = y)
        })
    }
    val moved = document.copy(sourceWidth = width, sourceHeight = height, strokes = strokes)
    val sections = sectionsOf(document).mapIndexed { index, section ->
        movedBandEdges(section) { x -> bandX(x, section.top, oldWidth, oldHeight, old.take(count), width, target) }
            .copy(top = sheet(sectionSpots[index].first).second, bodyTop = sheet(sectionSpots[index].second).second)
    }
    val withBands = if (sections.isEmpty()) moved else withSections(moved, sections)
    val extras = withBands.extras.deepCopy() as JsonValue.Obj
    extras.put(LEGACY_TABLET_MIGRATION_KEY, jsonObject(
        "from" to jsonString(LEGACY_TABLET_FROM),
        "sourceWidth" to jsonNumber(oldWidth),
        "sourceHeight" to jsonNumber(oldHeight),
        "pages" to jsonNumber(count.toDouble()),
        "frame" to jsonNumber(if (frame == PdfInkFrame.LEGACY) 1.0 else 2.0),
        "column" to jsonNumber(column),
        "at" to jsonString(now),
    ))
    return withBands.copy(extras = extras)
}

/**
 * Where an x across the page at a header row lands on the other sheet: the same fraction of that page's width.
 * Taken without the page's turn (a band runs across the sheet, not along the turned page), so the move and its
 * revert map an edge back to where it was.
 */
private fun bandX(x: Double, y: Double, fromWidth: Double, fromHeight: Double, from: List<PdfInkPage>, toWidth: Double, to: List<PdfInkPage>): Double {
    if (from.isEmpty() || to.isEmpty()) return x
    val flat = List(from.size) { 0 }
    val spot = sheetToPageSpot(x * fromWidth, y * fromHeight, from, flat, toFrame = false)
    return pageSpotToSheet(spot, to, flat).first / toWidth
}

/**
 * The band edges are x fractions of the sheet: when the sheet changes width they follow the paper like ink at the
 * header's row ([map] takes an old x to the new one). An edge on the sheet's own edge stays there (a full-width band
 * stays full width), and the minimum span is kept ([fitSectionEdges]) like desktop `keepSectionEdgesOnPage`. Parked
 * bands share the edges.
 */
private fun movedBandEdges(section: InkSection, map: (Double) -> Double): InkSection {
    val right = clampSectionWidth(section.width)
    val left = clampSectionLeft(section.left, right)
    val (nextLeft, nextRight) = fitSectionEdges(
        if (left <= 0.0) 0.0 else map(left).takeIf { it.isFinite() }?.coerceIn(0.0, 1.0) ?: left,
        if (right >= 1.0) 1.0 else map(right).takeIf { it.isFinite() }?.coerceIn(0.0, 1.0) ?: right,
    )
    val hidden = section.hidden
    return section.copy(
        left = nextLeft,
        width = nextRight,
        hidden = hidden?.copy(sections = hidden.sections.map { it.copy(left = nextLeft, width = nextRight) }),
    )
}

/** Undoes [moveLegacyTabletPdfInk] on a note that still has the sheet it got then; null when it carries no record. */
fun revertLegacyTabletPdfMove(document: InkDocument, pages: List<PdfRenderedPage>): InkDocument? {
    val record = document.extras.obj(LEGACY_TABLET_MIGRATION_KEY) ?: return null
    if (record.string("from") != LEGACY_TABLET_FROM) return null
    val oldWidth = record.double("sourceWidth") ?: return null
    val oldHeight = record.double("sourceHeight") ?: return null
    val frame = if (record.double("frame") == 1.0) PdfInkFrame.LEGACY else PdfInkFrame.PAGE
    val column = record.double("column") ?: DESKTOP_PDF_COLUMN_DEFAULT
    val count = minOf(LEGACY_TABLET_PDF_PAGE_CAP, pages.size)
    val turns = pages.take(count).map { if (frame == PdfInkFrame.LEGACY) it.turn else 0 }
    val current = desktopPdfInkPages(document.sourceWidth, document.sourceHeight, pdfFrameAspects(pages, frame), PdfInkLayoutPin(column)).take(count)
    val old = legacyTabletPdfInkPages(oldHeight, pages.map { it.renderedAspect() }).take(count)
    fun back(x: Double, y: Double): Pair<Double, Double> {
        val spot = sheetToPageSpot(x * document.sourceWidth, y * document.sourceHeight, current, turns, toFrame = false)
        val (px, py) = pageSpotToSheet(spot, old, turns)
        return px / oldWidth to py / oldHeight
    }
    val strokes = document.strokes.map { stroke ->
        stroke.copy(points = stroke.points.map { point -> back(point.x, point.y).let { (x, y) -> point.copy(x = x, y = y) } })
    }
    val sections = sectionsOf(document).map { section ->
        movedBandEdges(section) { x -> bandX(x, section.top, document.sourceWidth, document.sourceHeight, current, oldWidth, old) }
            .copy(top = back(0.5, section.top).second, bodyTop = back(0.5, section.bodyTop).second)
    }
    val restored = document.copy(sourceWidth = oldWidth, sourceHeight = oldHeight, strokes = strokes)
    val withBands = if (sections.isEmpty()) restored else withSections(restored, sections)
    val extras = withBands.extras.deepCopy() as JsonValue.Obj
    extras.fields.remove(LEGACY_TABLET_MIGRATION_KEY)
    return withBands.copy(extras = extras)
}

/**
 * A sheet point relative to the layout: [page] is the page whose band (the page and the gap below it) holds it.
 * Inside a page, [u]/[v] are page fractions; in a gap, [gap] is the fraction of the gap and [u] the page fraction
 * across; above the first page, [v] is negative and [above] the fraction of the top padding.
 */
internal data class PageSpot(val page: Int, val u: Double, val v: Double, val gap: Double? = null, val above: Double? = null)

/** Page-local turn of a page-shown (u, v) into the frame's page, for a page turned [turn] degrees by its /Rotate. */
internal fun turnIntoFrame(u: Double, v: Double, turn: Int): Pair<Double, Double> = when ((turn % 360 + 360) % 360) {
    90 -> v to 1 - u
    180 -> 1 - u to 1 - v
    270 -> 1 - v to u
    else -> u to v
}

internal fun turnOutOfFrame(a: Double, b: Double, turn: Int): Pair<Double, Double> = when ((turn % 360 + 360) % 360) {
    90 -> 1 - b to a
    180 -> 1 - a to 1 - b
    270 -> b to 1 - a
    else -> a to b
}

private fun inUnit(value: Double) = value in 0.0..1.0

internal fun sheetToPageSpot(px: Double, py: Double, pages: List<PdfInkPage>, turns: List<Int>, toFrame: Boolean): PageSpot {
    if (pages.isEmpty()) return PageSpot(-1, px, py)
    val first = pages.first()
    if (py < first.top) {
        return PageSpot(0, (px - first.left) / first.width, (py - first.top) / first.height, above = if (first.top > 0) py / first.top else 0.0)
    }
    val index = pages.indexOfLast { it.top <= py }.coerceAtLeast(0)
    val page = pages[index]
    val u = (px - page.left) / page.width
    val v = (py - page.top) / page.height
    val next = pages.getOrNull(index + 1)
    if (v > 1 && next != null) {
        val bottom = page.top + page.height
        val span = next.top - bottom
        return PageSpot(index, u, v, gap = if (span > 0) (py - bottom) / span else 0.0)
    }
    val turn = turns.getOrElse(index) { 0 }
    if (turn != 0 && inUnit(u) && inUnit(v)) {
        val (a, b) = if (toFrame) turnIntoFrame(u, v, turn) else turnOutOfFrame(u, v, turn)
        return PageSpot(index, a, b)
    }
    return PageSpot(index, u, v)
}

internal fun pageSpotToSheet(spot: PageSpot, pages: List<PdfInkPage>, turns: List<Int>): Pair<Double, Double> {
    val page = pages.getOrNull(spot.page) ?: return spot.u to spot.v
    val x = page.left + spot.u * page.width
    spot.above?.let { return x to it * page.top }
    spot.gap?.let { gap ->
        val next = pages.getOrNull(spot.page + 1)
        val bottom = page.top + page.height
        return x to if (next != null) bottom + gap * (next.top - bottom) else page.top + spot.v * page.height
    }
    // The turn was applied when the spot was read; the spot is already in the target page's orientation.
    return x to page.top + spot.v * page.height
}

// ---- one entry point for an Android client that writes on a PDF note --------------------------------------------

/**
 * What an Android editor needs to show and write a PDF note's ink. [document] is the ink to edit: the desktop sheet
 * for a note without ink, the old tablet ink moved once ([moved]), or the ink as stored. [pages] are the page boxes
 * of every page (no page cap) in that document's sheet px; [turns] how far to turn PdfRenderer's bitmap of each page
 * to show it in [frame]. [markerToRecord] is the `pdfFrame` value to add to the payload on the next save, or null.
 */
data class PdfNoteInkSetup(
    val document: InkDocument,
    val pages: List<PdfInkPage>,
    val frame: PdfInkFrame,
    val turns: List<Int>,
    val moved: Boolean,
    val markerToRecord: Int?,
)

fun preparePdfNoteInk(
    document: InkDocument,
    payload: JsonValue.Obj?,
    rendered: List<PdfRenderedPage>,
    sidePagesExist: Boolean,
    now: String,
): PdfNoteInkSetup {
    val frame = resolvePdfInkFrame(payload, sidePagesExist)
    val marker = pdfFrameMarkerToRecord(payload, rendered.any { it.turn % 360 != 0 }, sidePagesExist)
    val aspects = pdfFrameAspects(rendered, frame)
    var moved = false
    val ink = when {
        rendered.isEmpty() -> document
        document.strokes.isEmpty() && sectionsOf(document).isEmpty() -> {
            val (width, height) = canonicalPdfInkSheet(aspects)
            if (document.sourceWidth == width && document.sourceHeight == height && document.pdfLayoutPin() == null && document.paperStyle == "blank") document
            else document.copy(sourceWidth = width, sourceHeight = height, originX = 0.0, originY = 0.0, paperStyle = "blank", extras = withoutPin(document.extras))
        }
        isLegacyTabletPdfInk(document, rendered.map { it.renderedAspect() }) -> {
            moved = true
            moveLegacyTabletPdfInk(document, rendered, frame, now)
        }
        else -> document
    }
    return PdfNoteInkSetup(ink, pdfNoteInkPages(ink, aspects), frame, rendered.map { pdfFrameBitmapTurn(it, frame) }, moved, marker)
}

private fun withoutPin(extras: JsonValue.Obj): JsonValue.Obj {
    if (!extras.fields.containsKey(PDF_INK_LAYOUT_KEY)) return extras
    val copy = extras.deepCopy() as JsonValue.Obj
    copy.fields.remove(PDF_INK_LAYOUT_KEY)
    return copy
}
